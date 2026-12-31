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
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import { connectorNamed } from "./connector-list-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  answerWith,
  catalogueEntryById,
  mountServiceRows,
  press,
  settled,
  sentryServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  pastedTokenServer,
  mountPastedPagerDuty,
  mountDiscord,
  offersDisconnect,
  disconnectEntry,
  BUILD_BOT,
  RELEASE_BOT,
  usageClient,
  usageOf,
} from "./environment-connectors-plain-row-fixtures";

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

describe("Disconnect names the bots that stop", () => {
  it("lists and names both Sentry bots when one bot's only alerts are paused", async () => {
    const activeBot = {
      ...BUILD_BOT,
      title: "Active bot",
      triggers: [{ bindingId: "active-alert", line: "New Sentry issues" }],
    };
    const pausedBot = {
      ...RELEASE_BOT,
      title: "Paused bot",
      paused: true as const,
      triggers: [{ bindingId: "paused-alert", line: "Resolved Sentry issues" }],
      lastEvent: { at: "2026-12-01T10:00:00.000Z", deliveryId: "event-a" },
    };
    const harness = mountServiceRows("editor", () => [
      sentryServiceRow({
        status: "connected",
        statusReason: null,
        approval: null,
        tools: null,
      }),
    ]);
    await renderWithUsage(harness, "Sentry", () =>
      usageOf("sentry", [activeBot, pausedBot]),
    );

    const row = connectorNamed("Sentry");
    const count = within(row).getByRole("button", { name: "2 bots" });
    fireEvent.click(count);

    const listed = within(row).getByRole("list");
    const listedBots = within(listed).getAllByRole("listitem");
    expect(within(listedBots[0]).getByText("Active bot")).toBeTruthy();
    expect(within(listedBots[0]).queryByText("Paused")).toBeNull();
    expect(within(listedBots[0]).getByText("New Sentry issues")).toBeTruthy();
    expect(within(listedBots[1]).getByText("Paused bot")).toBeTruthy();
    expect(
      within(listedBots[1]).getByText("Resolved Sentry issues"),
    ).toBeTruthy();
    expect(within(listedBots[1]).getByText("Paused")).toBeTruthy();
    expect(
      within(listed).getAllByRole("button", { name: /^Edit/u }),
    ).toHaveLength(2);
    expect(
      within(listed).queryByRole("button", { name: /^Resume/u }),
    ).toBeNull();
    expect(within(listed).queryByText(/^Last issue /u)).toBeNull();

    await press("Sentry", disconnectEntry("Sentry"));

    const question = within(screen.getByRole("dialog"));
    expect(question.getByText("2 bots stop working with Sentry.")).toBeTruthy();
    const stoppedBots = within(question.getByRole("list")).getAllByRole(
      "listitem",
    );
    expect(within(stoppedBots[0]).getByText("Active bot")).toBeTruthy();
    expect(within(stoppedBots[1]).getByText("Paused bot")).toBeTruthy();
  });

  it("counts the bots that were too many to name, and gives no number of those that stop", async () => {
    const harness = mountServiceRows("editor", () => [
      sentryServiceRow({
        status: "connected",
        statusReason: null,
        approval: null,
        tools: null,
      }),
    ]);
    const named = usageOf("sentry", [BUILD_BOT, RELEASE_BOT]);
    await renderWithUsage(harness, "Sentry", () => ({
      ...named,
      installs: named.installs.map((install) => ({
        ...install,
        moreBots: true,
      })),
      unnamedBots: { sentry: 3 },
    }));

    const row = connectorNamed("Sentry");
    fireEvent.click(within(row).getByRole("button", { name: "5 bots" }));
    expect(within(row).getByText("3 more bots")).toBeTruthy();

    await press("Sentry", disconnectEntry("Sentry"));
    expect(screen.getByRole("dialog").textContent).toBe(
      "Disconnect Sentry?Bots in Acme stop working with Sentry.CancelDisconnect",
    );
  });

  it("asks once about a service with a pasted token, saying both what stops and what becomes of the secret", async () => {
    const harness = mountPagerDutyWithSecret();
    await renderWithUsage(harness, "PagerDuty", () => null);

    await press("PagerDuty", disconnectEntry("PagerDuty"));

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

      await press("Discord", disconnectEntry("Discord"));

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
    await press("Discord", disconnectEntry("Discord"));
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

      await press("PagerDuty", disconnectEntry("PagerDuty"));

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
});
