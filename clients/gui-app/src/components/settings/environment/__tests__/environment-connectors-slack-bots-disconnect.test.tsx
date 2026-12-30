import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaitingBot } from "@traycer/protocol/environment/connector-chat-services";
import { type ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";

import {
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  catalogueEntryById,
  press,
  serverDeclaration,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  menuOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  REVIEWER,
  TRIAGE,
  HELPER,
  openTaskBot,
  waitingBot,
  openTask,
  SlackServer,
  CONNECTED,
  mountPage,
  slack,
  leavePage,
} from "./environment-connectors-slack-page-support";

const navigation = vi.hoisted(() => ({
  refuse: false,
  intents: [] as unknown[],
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: (
    _navigate: unknown,
    intent: unknown,
    options: { readonly onRejected?: (error: Error) => void } | undefined,
  ) => {
    navigation.intents.push(intent);
    if (navigation.refuse) options?.onRejected?.(new Error("Route failed"));
    return true;
  },
}));

// The harness's computer requester is signed in as the fixture's own user; a
// task's name is only read where it and the app name the same person.
vi.mock(
  "@traycer-clients/shared/test-fixtures/request-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/test-fixtures/request-context")
      >();
    const { createAuthenticatedUserFixture } =
      await import("@traycer-clients/shared/test-fixtures/authenticated-user");
    return {
      ...actual,
      createRequestContextFixture: (
        overrides: Parameters<typeof actual.createRequestContextFixture>[0],
      ) =>
        actual.createRequestContextFixture({
          ...overrides,
          user: {
            ...createAuthenticatedUserFixture(undefined),
            user: {
              ...createAuthenticatedUserFixture(undefined).user,
              id: "team-test-user",
            },
          },
        }),
    };
  },
);

beforeEach(() => {
  navigation.refuse = false;
  navigation.intents.length = 0;
});

afterEach(leavePage);

describe("Disconnect", () => {
  it("names the environment on Slack's and Linear's rows", async () => {
    await mountPage(new SlackServer(), CONNECTED);

    await waitForOffer(() =>
      expect(menuOf(slack())).toEqual(["Disconnect for Acme"]),
    );
    expect(menuOf(connectorNamed("Linear"))).toEqual([
      "New bot",
      "Disconnect for Acme",
    ]);
  });

  async function question(row: string, entry: string): Promise<string> {
    await press(row, entry);
    return (await screen.findByRole("dialog")).textContent;
  }

  const THREE = [REVIEWER, TRIAGE, HELPER];

  it.each<[string, readonly ConnectorUsageBot[], string]>([
    [
      "three bots",
      THREE,
      "Reviewer, Triage and Helper leave Slack. Added again, they start with no channels.",
    ],
    [
      "one bot",
      [REVIEWER],
      "Reviewer leaves Slack. Added again, it starts with no channels.",
    ],
  ])("says what happens to %s", async (_case, bots, sentence) => {
    const server = new SlackServer();
    server.slackBots = bots;
    await mountPage(server, CONNECTED);
    await within(slack()).findByRole("button", {
      name: new RegExp(`^${bots.length} bots?$`, "u"),
    });

    expect(await question("Slack", "Disconnect for Acme")).toContain(sentence);
  });

  const ASKED_AWAY = waitingBot("task-away", "chat-asked", "Asked", "bot");

  it.each<[string, WaitingBot]>([
    ["a task that isn't open", ASKED_AWAY],
    ["a person who can't end its wait", { ...ASKED_AWAY, canEdit: false }],
  ])("names a waiting bot of %s", async (_case, bot) => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    server.waiting = [
      bot,
      {
        ...waitingBot("task-away", "chat-teams", "Elsewhere", "bot"),
        provider: "teams",
      },
    ];
    await mountPage(server, CONNECTED);
    await within(slack()).findByRole("button", { name: "1 bot" });

    const text = await question("Slack", "Disconnect for Acme");

    expect(text).toContain(
      "Reviewer and Asked leave Slack. Added again, they start with no channels.",
    );
    expect(text).not.toContain("Elsewhere");
  });

  it.each<[string, SlackServer["waiting"], string[]]>([
    ["can't be read", "unread", ["Disconnect for Acme"]],
    ["aren't known to the server", null, ["Disconnect for Acme"]],
  ])(
    "asks its general question when the waiting bots %s",
    async (_case, waiting, entries) => {
      const server = new SlackServer();
      server.slackBots = [REVIEWER];
      server.waiting = waiting;
      openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
      await mountPage(server, CONNECTED);
      await within(slack()).findByRole("button", { name: "1 bot" });
      await waitForOffer(() => expect(menuOf(slack())).toEqual(entries));

      expect(await question("Slack", "Disconnect for Acme")).toContain(
        "Bots in Acme stop working with Slack.",
      );
    },
  );

  it("asks its general question when the bots can't be read", async () => {
    const server = new SlackServer();
    server.slackBots = null;
    await mountPage(server, CONNECTED);
    await waitFor(() =>
      expect(within(slack()).getByText("Bot count unavailable")).toBeDefined(),
    );

    const text = await question("Slack", "Disconnect for Acme");

    expect(text).toContain("Bots in Acme stop working with Slack.");
  });

  it("names the bots when Slack's tools server was renamed", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    await mountPage(server, {
      ...CONNECTED,
      slack: {
        ...CONNECTED.slack,
        tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
        actionSnapshot: slackServiceRow(SELECTED_TOOLS_SERVER_ID, true)
          .actionSnapshot,
      },
      tools: serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "acme-chat",
        catalogueEntryById("slack").url,
        { key: "acme-chat", revision: 1, toolToggles: {}, offFor: [] },
      ),
    });
    await within(connectorNamed("acme-chat")).findByRole("button", {
      name: "1 bot",
    });

    expect(await question("acme-chat", "Disconnect for Acme")).toContain(
      "Reviewer leaves Slack. Added again, it starts with no channels.",
    );
  });

  it("leaves Linear its own sentence", async () => {
    const server = new SlackServer();
    server.linearBots = [TRIAGE];
    await mountPage(server, CONNECTED);
    await within(connectorNamed("Linear")).findByRole("button", {
      name: "1 bot",
    });

    const text = await question("Linear", "Disconnect for Acme");

    expect(text).toContain(
      "Triage and the team’s other agents stop working with Linear.",
    );
    confirmDisconnect();
  });
});
