import "../../../../__tests__/test-browser-apis";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ProposalEditContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { DetailedBotContext } from "@/components/courier/detailed-bot-context";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import {
  connectorLineText,
  type DrawnConnectorLine,
} from "@/components/courier/courier-connector-lines";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BOT,
  createServer,
  endTriggersTest,
  startTriggersTest,
  stored,
  type Server,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { computer } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const SESSION: TriggerProposalSession = {
  bot: {
    taskId: "task-1",
    botOwnerKey: "owner-1",
    botChatId: "bot-chat-1",
  },
  hostId: "host-1",
  canEdit: true,
  publishedCopy: false,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

const WATCHING: DrawnConnectorLine = {
  kind: "watching",
  provider: "sentry",
  bindingId: "binding-1",
  line: "Watching new issues in Sentry",
};

const RECEIVER: DrawnConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: { chatId: "worker-1", name: "Sentry triage" },
};

const BOT_RECEIVER: DrawnConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: null,
};

function draw(
  line: DrawnConnectorLine,
  session: TriggerProposalSession | null,
): void {
  render(
    <DetailedBotContext.Provider
      value={{
        chatId: "bot-chat-1",
        botChatId: "bot-chat-1",
        botName: "Incident triage",
      }}
    >
      <TriggerProposalContext.Provider value={session}>
        <CourierConnectorLine segmentId="segment-1" line={line} />
      </TriggerProposalContext.Provider>
    </DetailedBotContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  closeBotSettings();
});

describe("the line about a trigger", () => {
  it.each([
    {
      line: WATCHING,
      words: "Watching new issues in Sentry",
      opensOn: { kind: "trigger", bindingId: "binding-1" },
    },
    { line: RECEIVER, words: "Sentry › Sentry triage", opensOn: null },
    { line: BOT_RECEIVER, words: "Sentry › Incident triage", opensOn: null },
  ])(
    "says “$words” and opens the bot's triggers where it points",
    ({ line, words, opensOn }) => {
      draw(line, SESSION);

      const button = screen.getByRole("button", { name: words });
      fireEvent.click(button);

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: "task-1",
        botChatId: "bot-chat-1",
        view: "settings",
        initialTab: "triggers",
        triggersOn: opensOn,
        opener: button,
      });
    },
  );

  it("is only its words where there is no bot to open", () => {
    draw(WATCHING, null);

    expect(screen.getByText("Watching new issues in Sentry")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

const PAGERDUTY: DrawnConnectorLine = {
  kind: "watching",
  provider: "pagerduty",
  bindingId: "pd-1",
  line: "All services · Incident triggered",
};

const PAGERDUTY_TRIGGER = stored({
  id: "pd-1",
  provider: "pagerduty",
  installKey: "PD1",
  scopeKey: "all",
  triggers: [{ kind: "incident.triggered", parameters: {} }],
});

/** Each line in the chat where it was written, over the bot's one list. */
function drawCards(
  server: Server,
  lines: Readonly<Record<string, DrawnConnectorLine>>,
): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <HostDirectoryReadingContext
          value={{ entries: [computer("host-1", "Old Mac")], loading: false }}
        >
          <TriggerProposalContext value={{ ...SESSION, bot: BOT }}>
            <ProposalEditContext value>
              {Object.entries(lines).map(([segmentId, line]) => (
                <CourierConnectorLine
                  key={segmentId}
                  segmentId={segmentId}
                  line={line}
                />
              ))}
            </ProposalEditContext>
          </TriggerProposalContext>
        </HostDirectoryReadingContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
  );
}

describe("the line about a PagerDuty trigger", () => {
  beforeEach(startTriggersTest);
  afterEach(endTriggersTest);

  it("is the card of the running trigger, with Edit and Pause", async () => {
    drawCards(createServer({ bindings: [PAGERDUTY_TRIGGER] }), {
      first: PAGERDUTY,
    });

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText("PagerDuty");
    screen.getByText(
      "All services · Incident triggered · High and low urgency",
    );
    screen.getByRole("button", { name: "Edit" });
    expect(connectorLineText(PAGERDUTY, "Incident triage")).toBe("PagerDuty");
  });

  it("keeps the words it was set with, and no button, once the trigger is gone", () => {
    drawCards(createServer({ bindings: [] }), { first: PAGERDUTY });

    screen.getByText("PagerDuty");
    screen.getByText(PAGERDUTY.line);
    expect(screen.queryByRole("button")).toBeNull();
  });

  const NARROWER = {
    ...PAGERDUTY_TRIGGER,
    triggers: [
      { kind: "incident.triggered", parameters: { urgencies: ["high"] } },
    ],
    origin: "chat" as const,
    originRef: "call-2",
  };
  const NARROWER_WORDS = "All services · Incident triggered · High urgency";

  it("leaves the words of one that another took the place of, with nothing to press", async () => {
    drawCards(createServer({ bindings: [NARROWER] }), {
      first: { ...PAGERDUTY, originRef: "call-1" },
      second: { ...PAGERDUTY, line: "Narrower", originRef: "call-2" },
    });

    await screen.findByRole("button", { name: "Pause" });

    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Edit",
      "Pause",
    ]);
    expect(
      screen.getAllByText(/^All services/).map((w) => w.textContent),
    ).toEqual([PAGERDUTY.line, NARROWER_WORDS]);
    expect(screen.getAllByText(/^I only answer while/)).toHaveLength(1);
  });

  it("leaves them too where a person's Allow of a card did that", async () => {
    const server = createServer({
      bindings: [{ ...NARROWER, originRef: "proposal-block-1" }],
    });
    drawCards(server, { first: { ...PAGERDUTY, originRef: "call-1" } });
    await waitFor(() =>
      expect(server.requests.map(({ op }) => op)).toContain("bindings.list"),
    );

    screen.getByText(PAGERDUTY.line);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads as the trigger once a person edited it, which replaces nothing", async () => {
    drawCards(
      createServer({ bindings: [{ ...NARROWER, originRef: "call-1" }] }),
      { first: { ...PAGERDUTY, originRef: "call-1" } },
    );

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText(NARROWER_WORDS);
  });
});
