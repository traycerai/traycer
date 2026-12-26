import { withRouter } from "@/__tests__/connector-router";
import { declaredServer } from "./mcp-skills-test-support";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  SLACK_OWNERSHIP_GENERATION,
  CUSTOM_NAME,
  answerWith,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
  MOVED_AT,
  SERVICES_READ,
  rereadServices,
} from "./environment-connectors-plain-row-support";
import { connectorNamed, choose } from "./connector-list-test-support";
import {
  pastedTokenServer,
  connectedToolsService,
  EVENTS_INSTALL_KEY,
  connectedEvents,
  mountPastedPagerDuty,
  mountBrowserSignIn,
  mountDiscord,
  moreOf,
  disconnectEntry,
  offersDisconnect,
  BUILD_BOT,
  RELEASE_BOT,
  usageClient,
  usageOf,
} from "./environment-connectors-plain-row-fixtures";

/** A connector added by hand, signed in through the browser or holding only a leftover sign-in. */
function mountHandAddedOAuth() {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    CUSTOM_NAME,
    "https://tools.example.com/mcp",
    null,
  );
  const signedOut = startedOAuthAuthnServer(declaration);
  let disconnected = false;
  const connected = connectedOAuthAuthnServer(declaration);
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [disconnected ? signedOut : connected] }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `POST ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
    () => {
      disconnected = true;
      return { status: 200, text: JSON.stringify({ server: signedOut }) };
    },
  );
  return harness;
}

/** `usage` where more bots use each install than this person may see. */
function withMoreBots(usage: ConnectorUsageResponse): ConnectorUsageResponse {
  return {
    ...usage,
    installs: usage.installs.map((install) => ({
      ...install,
      moreBots: true,
    })),
  };
}

const ASKED_PRESSES = [
  {
    disconnect: "an events-only service",
    row: "Discord",
    named: "Discord",
    mount: () => mountDiscord(Promise.resolve()),
  },
  {
    disconnect: "a browser-signed-in service's server",
    row: "Slack",
    named: "Slack",
    mount: () => mountBrowserSignIn("slack", Promise.resolve()),
  },
  {
    disconnect: "a tools-only service's server",
    row: "Notion",
    named: "Notion",
    mount: () => mountBrowserSignIn("notion", Promise.resolve()),
  },
  {
    disconnect: "a connector added by hand",
    row: CUSTOM_NAME,
    named: CUSTOM_NAME,
    mount: () => mountHandAddedOAuth(),
  },
];

async function renderReady(harness: TeamPageHarness, row: string) {
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await offersDisconnect(row);
  await settled(harness);
}

/** The ready page, its bots read answering what `read` says. */
async function renderWithUsage(
  harness: TeamPageHarness,
  row: string,
  read: () => ConnectorUsageResponse | null,
) {
  render(
    <BotConnectorSettingsClientContext value={usageClient(read)}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: withRouter(harness) },
  );
  await offersDisconnect(row);
  await settled(harness);
}

/** The page under a source the case can change while the question is open. */
async function renderAs(harness: TeamPageHarness, row: string) {
  const page = (source: ConfigurationSource) => (
    <ConfigurationSourceContext.Provider value={source}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
  const view = render(page(poolSource("editor")), {
    wrapper: withRouter(harness),
  });
  await offersDisconnect(row);
  await settled(harness);
  return {
    becomes: (source: ConfigurationSource) => view.rerender(page(source)),
  };
}

const PASTED_SECRET_ID = "77777777-7777-4777-8777-777777777777";

/** PagerDuty whose pasted token is a secret the person added themselves. */
function mountPagerDutyWithSecret() {
  const { harness } = mountPastedPagerDuty({
    serverName: "pagerduty",
    toolsNamed: true,
    answered: Promise.resolve(),
  });
  const declaration = declaredServer({
    serverId: SELECTED_TOOLS_SERVER_ID,
    name: "pagerduty",
    url: catalogueEntryById("pagerduty").url,
    item: { key: "pagerduty", revision: 1, toolToggles: {}, offFor: [] },
    credential: {
      kind: "secret",
      secretId: PASTED_SECRET_ID,
      secretName: "Pager token",
      owned: false,
    },
  });
  const pasted = pastedTokenServer(declaration);
  answerWith(harness, `GET ${MCP_SERVERS_PATH}`, {
    status: 200,
    text: JSON.stringify({
      servers: [
        {
          ...pasted,
          credentials: {
            ...pasted.credentials,
            pat: { present: true, secretId: PASTED_SECRET_ID },
          },
        },
      ],
    }),
  });
  harness.cloudResponses.set("GET /api/v3/environments/env-a/secrets", () => ({
    status: 200,
    text: JSON.stringify({
      secrets: [
        {
          id: PASTED_SECRET_ID,
          name: "Pager token",
          kind: "secret",
          hosts: [],
        },
      ],
    }),
  }));
  return harness;
}

describe("Disconnect asks before it sends", () => {
  it.each(ASKED_PRESSES)(
    "asks about $disconnect in the environment's words and sends nothing before the answer",
    async ({ row, named, mount }) => {
      const harness = mount();
      await renderReady(harness, row);

      await press(row, disconnectEntry(row));

      const question = within(
        screen.getByRole("dialog", { name: `Disconnect ${named}?` }),
      );
      expect(
        question.getByText(`Bots in Acme stop working with ${named}.`),
      ).toBeTruthy();
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);
    },
  );

  it("opens a service's question with focus on Cancel, not on Disconnect", async () => {
    const harness = mountDiscord(Promise.resolve());
    await renderReady(harness, "Discord");

    await press("Discord", "Disconnect");

    const cancel = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Cancel" },
    );
    await waitFor(() => expect(document.activeElement).toBe(cancel));
  });

  it.each([ASKED_PRESSES[0], ASKED_PRESSES[3]])(
    "speaks of your bots in Personal when asking about $disconnect",
    async ({ row, named, mount }) => {
      const harness = mount();
      const page = await renderAs(harness, row);
      const source = poolSource("owner");
      if (source.kind !== "pool") throw new Error("poolSource reads the pool");
      page.becomes({ ...source, configuration: "personal" });

      await press(
        row,
        row === "Slack" ? "Disconnect for Personal" : "Disconnect",
      );

      expect(
        within(
          screen.getByRole("dialog", { name: `Disconnect ${named}?` }),
        ).getByText(`Your bots stop working with ${named}.`),
      ).toBeTruthy();
    },
  );

  it.each(ASKED_PRESSES)(
    "sends nothing for $disconnect on Cancel or Esc, and returns focus to the button",
    async ({ row, mount }) => {
      const harness = mount();
      await renderReady(harness, row);
      const more = moreOf(row);

      for (const answer of ["Cancel", "Escape"]) {
        more.blur();
        choose(connectorNamed(row), disconnectEntry(row));
        const question = screen.getByRole("dialog");
        if (answer === "Escape") fireEvent.keyDown(question, { key: "Escape" });
        else
          fireEvent.click(
            within(question).getByRole("button", { name: "Cancel" }),
          );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(more));
        await settled(harness);
        expect(authnWritesSince(harness, 0)).toEqual([]);
      }
    },
  );

  it("sends one request when the question's Disconnect for a connector added by hand is pressed twice before it redraws", async () => {
    const harness = mountHandAddedOAuth();
    await renderReady(harness, CUSTOM_NAME);
    await press(CUSTOM_NAME, "Disconnect");
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await Promise.resolve();
      });
    });
    await settled(harness);

    expect(authnWritesSince(harness, 0).map(({ method }) => method)).toEqual([
      "POST",
    ]);
  });

  it.each([
    { press: "second press of a double press", detail: 2, opens: false },
    { press: "separate press", detail: 1, opens: true },
  ])(
    "lets a $press right after the answer reach the page: $opens",
    async ({ detail, opens }) => {
      const harness = mountDiscord(Promise.resolve());
      await renderReady(harness, "Discord");
      const behind = screen.getByRole("button", { name: "Add custom" });
      await press("Discord", "Disconnect");
      confirmDisconnect();

      fireEvent.click(behind, { detail });

      expect(screen.queryByRole("dialog") !== null).toBe(opens);
      await settled(harness);
    },
  );

  it("does not answer a service's question with the second press of the double press that opened it", async () => {
    const harness = mountDiscord(Promise.resolve());
    await renderReady(harness, "Discord");
    await press("Discord", "Disconnect");
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    });
    expect(confirm).toHaveProperty("disabled", false);

    fireEvent.click(confirm, { detail: 2 });

    await settled(harness);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it("asks once about a service with a pasted token, saying both what stops and what becomes of the secret", async () => {
    const harness = mountPagerDutyWithSecret();
    await renderReady(harness, "PagerDuty");

    await press("PagerDuty", "Disconnect");

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const question = within(screen.getByRole("dialog"));
    expect(
      question.getByText(
        "Bots in Acme stop working with PagerDuty until it's connected again.",
      ),
    ).toBeTruthy();
    expect(
      await question.findByText("Its secret, Pager token, stays on Secrets."),
    ).toBeTruthy();
    const confirm = question.getByRole("button", { name: "Disconnect" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    // An Enter still held from the row's button must not confirm.
    expect(document.activeElement).toBe(
      question.getByRole("button", { name: "Cancel" }),
    );
    fireEvent.click(confirm);
    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toHaveLength(1);
  });

  it.each([
    {
      read: "one bot",
      usage: usageOf("discord", [BUILD_BOT]),
      says: "1 bot stops working with Discord.Build bot",
      lists: 1,
    },
    {
      read: "two bots",
      usage: usageOf("discord", [BUILD_BOT, RELEASE_BOT]),
      says: "2 bots stop working with Discord.Build botRelease bot",
      lists: 1,
    },
    { read: "no bot", usage: usageOf("discord", []), says: "", lists: 0 },
    {
      read: "bots this person may not see",
      usage: withMoreBots(usageOf("discord", [BUILD_BOT])),
      says: "Bots in Acme stop working with Discord.",
      lists: 0,
    },
    {
      read: "a failed read",
      usage: null,
      says: "Bots in Acme stop working with Discord.",
      lists: 0,
    },
  ])(
    "says how many bots stop and names them, given $read",
    async ({ usage, says, lists }) => {
      const harness = mountDiscord(Promise.resolve());
      await renderWithUsage(harness, "Discord", () => usage);

      await press("Discord", "Disconnect");

      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toBe(
        `Disconnect Discord?${says}CancelDisconnect`,
      );
      expect(within(dialog).queryAllByRole("list")).toHaveLength(lists);
    },
  );

  it("keeps the bots as they stood at the press, though the read answers differently under the question", async () => {
    const harness = mountDiscord(Promise.resolve());
    let usage = usageOf("discord", [BUILD_BOT]);
    let reads = 0;
    await renderWithUsage(harness, "Discord", () => {
      reads += 1;
      return usage;
    });
    await press("Discord", "Disconnect");
    const asked = screen.getByRole("dialog").textContent;
    const readsAtPress = reads;

    usage = usageOf("discord", [BUILD_BOT, RELEASE_BOT]);
    await act(() => refreshConnectorUsage(harness.queryClient));
    await settled(harness);

    expect(reads).toBeGreaterThan(readsAtPress);
    expect(asked).toContain("1 bot stops working with Discord.Build bot");
    expect(screen.getByRole("dialog").textContent).toBe(asked);
  });

  it.each([
    {
      read: "one bot",
      bots: [BUILD_BOT],
      says: "1 bot stops working with PagerDuty until it's connected again.Build bot",
    },
    { read: "no bot", bots: [], says: "" },
  ])(
    "keeps the pasted secret's line beside the bots, given $read",
    async ({ bots, says }) => {
      const harness = mountPagerDutyWithSecret();
      await renderWithUsage(harness, "PagerDuty", () =>
        usageOf("pagerduty", bots),
      );

      await press("PagerDuty", "Disconnect");

      const dialog = screen.getByRole("dialog");
      await within(dialog).findByText(
        "Its secret, Pager token, stays on Secrets.",
      );
      await settled(harness);
      expect(dialog.textContent).toBe(
        `Disconnect PagerDuty?${says}Its secret, Pager token, stays on Secrets.CancelDisconnect`,
      );
    },
  );

  it("closes the question without sending when the right to edit is lost, and leaves it closed when it returns", async () => {
    const harness = mountDiscord(Promise.resolve());
    const page = await renderAs(harness, "Discord");
    await press("Discord", "Disconnect");
    expect(screen.getByRole("dialog")).toBeTruthy();

    page.becomes(poolSource("viewer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    page.becomes(poolSource("editor"));

    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it("closes the question without sending when the environment is switched", async () => {
    const harness = mountDiscord(Promise.resolve());
    // Both environments' reads stay cached.
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Infinity },
    });
    const page = await renderAs(harness, "Discord");
    const source = poolSource("editor");
    if (source.kind !== "pool") throw new Error("poolSource reads the pool");
    await press("Discord", "Disconnect");

    page.becomes({ ...source, environmentId: "env-b" });
    expect(screen.queryByRole("dialog")).toBeNull();
    page.becomes(source);
    await waitFor(() => expect(screen.getByText("Discord")).toBeTruthy());

    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it.each([
    { kind: "an events-only service", row: "Discord" },
    { kind: "a service's tools alone", row: "Notion" },
  ])(
    "sends the row as it stood at the press for $kind, though it changed under the question",
    async ({ row }) => {
      const harness =
        row === "Discord"
          ? mountDiscord(Promise.resolve())
          : mountBrowserSignIn("notion", Promise.resolve());
      await renderReady(harness, row);
      const pressed =
        row === "Discord"
          ? connectedEvents("discord").actionSnapshot
          : connectedToolsService("notion", SELECTED_TOOLS_SERVER_ID)
              .actionSnapshot;
      await press(row, disconnectEntry(row));

      const changed =
        row === "Discord"
          ? {
              catalogueId: "discord",
              tools: null,
              events: connectedEvents("discord").events,
              actionSnapshot: {
                tools: null,
                install: {
                  installKey: EVENTS_INSTALL_KEY,
                  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                  credentialRevision: 2,
                },
              },
            }
          : {
              ...connectedToolsService("notion", SELECTED_TOOLS_SERVER_ID),
              actionSnapshot: {
                tools: {
                  serverId: SELECTED_TOOLS_SERVER_ID,
                  updatedAt: MOVED_AT,
                },
                install: null,
              },
            };
      answerWith(harness, SERVICES_READ, {
        status: 200,
        text: JSON.stringify({ connectors: [changed] }),
      });
      await rereadServices(harness);
      await settled(harness);
      confirmDisconnect();
      await settled(harness);

      expect(authnWritesSince(harness, 0).map(({ body }) => body)).toEqual([
        expect.objectContaining({ actionSnapshot: pressed }),
      ]);
    },
  );
});
