import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  only,
  startTriggersTest,
  stored,
  type Server,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { withTriggerTask } from "@/components/chat/segments/__tests__/trigger-task-fixture";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { computer } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const SESSION: TriggerProposalSession = {
  bot: BOT,
  hostId: "host-1",
  canEdit: true,
  publishedCopy: false,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

const THREAD_SESSION: TriggerProposalSession = {
  ...SESSION,
  bot: { ...SESSION.bot, botChatId: "thread-chat-1" },
  threadBot: {
    key: SESSION.bot,
    hostId: "host-1",
  },
};
const PUBLISHED_THREAD_SESSION: TriggerProposalSession = {
  ...THREAD_SESSION,
  publishedCopy: true,
  bot: { ...THREAD_SESSION.bot, botOwnerKey: "teammate-owner" },
  threadBot: {
    key: { ...BOT, botOwnerKey: "teammate-owner" },
    hostId: "host-1",
  },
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
    <QueryClientProvider client={new QueryClient()}>
      <DetailedBotContext.Provider
        value={{
          chatId: session?.bot.botChatId ?? BOT.botChatId,
          botChatId: BOT.botChatId,
          botName: "Incident triage",
        }}
      >
        <TriggerProposalContext.Provider value={session}>
          <CourierConnectorLine segmentId="segment-1" line={line} />
        </TriggerProposalContext.Provider>
      </DetailedBotContext.Provider>
    </QueryClientProvider>,
    { wrapper: withTriggerTask(BOT) },
  );
}

afterEach(() => {
  cleanup();
  closeBotSettings();
  coolAllEpics();
});

describe.each([
  { place: "a bot chat", session: SESSION },
  { place: "a thread", session: THREAD_SESSION },
])("the line about a trigger in $place", ({ session }) => {
  it.each([
    {
      line: WATCHING,
      words: "Watching new issues in Sentry",
      opensOn: { kind: "trigger", bindingId: "binding-1" },
    },
    { line: RECEIVER, words: "Sentry › Sentry triage", opensOn: null },
    { line: BOT_RECEIVER, words: "Sentry › Incident triage", opensOn: null },
  ])(
    "says “$words” and opens the owning bot's Triggers tab where it points",
    ({ line, words, opensOn }) => {
      draw(line, session);

      const button = screen.getByRole("button", { name: words });
      fireEvent.click(button);

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: BOT.taskId,
        botOwnerKey: BOT.botOwnerKey,
        botChatId: BOT.botChatId,
        view: "settings",
        initialTab: "triggers",
        triggersOn: opensOn,
        opener: button,
      });
    },
  );
});

describe("a trigger line without a matching bot", () => {
  it("leaves a published thread's Sentry watching line plain when its parent owner differs from the local fork", () => {
    draw(WATCHING, PUBLISHED_THREAD_SESSION);

    expect(screen.getByText(WATCHING.line)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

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

type Lines = Readonly<Record<string, DrawnConnectorLine>>;

/**
 * Each line in the chat where it was written, over the bot's one list. Answers
 * how to draw the chat with other lines.
 */
function drawCardsInSession(
  server: Server,
  lines: Lines,
  session: TriggerProposalSession,
): (next: Lines) => void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
        // The app's own: a card drawn within it doesn't read the list again.
        staleTime: 60 * 1000,
      },
    },
  });
  const chat = (drawn: Lines) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <HostDirectoryReadingContext
          value={{ entries: [computer("host-1", "Old Mac")], loading: false }}
        >
          <TriggerProposalContext value={session}>
            <ProposalEditContext value>
              {Object.entries(drawn).map(([segmentId, line]) => (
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
    </QueryClientProvider>
  );
  const { rerender } = render(chat(lines), {
    wrapper: withTriggerTask(BOT),
  });
  return (next) => rerender(chat(next));
}

function drawCards(server: Server, lines: Lines): (next: Lines) => void {
  return drawCardsInSession(server, lines, SESSION);
}

describe("the line about a PagerDuty trigger", () => {
  beforeEach(startTriggersTest);
  afterEach(() => {
    vi.useRealTimers();
    endTriggersTest();
  });

  const WATCHING_ALL =
    "Watching all PagerDuty services. New incidents appear here.";

  it("is the card of the running trigger, with Edit and Pause", async () => {
    drawCards(createServer({ bindings: [PAGERDUTY_TRIGGER] }), {
      first: PAGERDUTY,
    });

    await screen.findByRole("button", { name: "Pause" });
    screen.getByText("PagerDuty");
    screen.getByText(WATCHING_ALL);
    screen.getByRole("button", { name: "Edit" });
    expect(connectorLineText(PAGERDUTY, "Incident triage")).toBe("PagerDuty");
  });

  it("reads and opens the parent bot's trigger from a thread card", async () => {
    const server = createServer({ bindings: [PAGERDUTY_TRIGGER] });
    drawCardsInSession(server, { first: PAGERDUTY }, THREAD_SESSION);

    await screen.findByRole("button", { name: "Edit" });

    expect(only(server, "bindings.list")).toMatchObject([{ bot: BOT }]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      view: "settings",
      initialTab: "triggers",
      triggersOn: { kind: "trigger", bindingId: "pd-1" },
    });
  });

  it("omits Edit when a published thread's parent key differs from the local fork", async () => {
    const server = createServer({ bindings: [PAGERDUTY_TRIGGER] });
    drawCardsInSession(server, { first: PAGERDUTY }, PUBLISHED_THREAD_SESSION);

    await screen.findByRole("button", { name: "Pause" });

    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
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
      screen.getAllByText(/^(All services|Watching)/).map((w) => w.textContent),
    ).toEqual([PAGERDUTY.line, WATCHING_ALL]);
    expect(screen.queryByText(/^I only answer while/)).toBeNull();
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
    screen.getByText(WATCHING_ALL);
  });

  /** The trigger as the bot's `call` set it, and that call's line. */
  function setBy(call: string, urgency: "high" | "low") {
    return {
      trigger: {
        ...NARROWER,
        originRef: call,
        triggers: [
          { kind: "incident.triggered", parameters: { urgencies: [urgency] } },
        ],
      },
      line: { ...PAGERDUTY, line: `Set by ${call}`, originRef: call },
    };
  }
  const ONE = setBy("call-1", "low");
  const TWO = setBy("call-2", "high");
  const THREE = setBy("call-3", "low");

  /** What each card says, with its buttons. */
  function cards(): (string | null)[] {
    return screen
      .getAllByText(/^(Watching|Set by|Edit$|Pause$)/)
      .map((part) => part.textContent);
  }
  const running = [WATCHING_ALL, "Edit", "Pause"];

  it("moves the buttons to the newest card each time the bot changes its trigger", async () => {
    const server = createServer({ bindings: [ONE.trigger] });
    const drawNext = drawCards(server, { one: ONE.line });
    await waitFor(() => expect(cards()).toEqual(running));

    server.state.bindings = [TWO.trigger];
    drawNext({ one: ONE.line, two: TWO.line });
    await waitFor(() => expect(cards()).toEqual(["Set by call-1", ...running]));

    server.state.bindings = [THREE.trigger];
    drawNext({ one: ONE.line, two: TWO.line, three: THREE.line });
    await waitFor(() =>
      expect(cards()).toEqual(["Set by call-1", "Set by call-2", ...running]),
    );
    expect(only(server, "bindings.list")).toHaveLength(3);
  });

  it("reads the list once for two changes that are drawn together", async () => {
    const server = createServer({ bindings: [ONE.trigger] });
    const drawNext = drawCards(server, { one: ONE.line });
    await waitFor(() => expect(cards()).toEqual(running));

    server.state.bindings = [THREE.trigger];
    drawNext({ one: ONE.line, two: TWO.line, three: THREE.line });

    await waitFor(() =>
      expect(cards()).toEqual(["Set by call-1", "Set by call-2", ...running]),
    );
    expect(only(server, "bindings.list")).toHaveLength(2);
  });

  it("reads it again for a change made while it was being read", async () => {
    const server = createServer({ bindings: [ONE.trigger] });
    const drawNext = drawCards(server, { one: ONE.line });
    await waitFor(() => expect(cards()).toEqual(running));

    const answer = Promise.withResolvers<void>();
    server.state.bindings = [TWO.trigger];
    server.state.listAnswerHold = answer.promise;
    drawNext({ one: ONE.line, two: TWO.line });
    await waitFor(() => expect(only(server, "bindings.list")).toHaveLength(2));
    server.state.bindings = [THREE.trigger];
    server.state.listAnswerHold = null;
    drawNext({ one: ONE.line, two: TWO.line, three: THREE.line });
    answer.resolve();

    await waitFor(() =>
      expect(cards()).toEqual(["Set by call-1", "Set by call-2", ...running]),
    );
    expect(only(server, "bindings.list")).toHaveLength(3);
  });

  /** Runs until every read, and what its answer sets going, is over. */
  const settled = () => act(() => vi.advanceTimersByTimeAsync(100));

  it("reads it once for a trigger that is gone, however often its line is drawn", async () => {
    vi.useFakeTimers();
    const server = createServer({ bindings: [ONE.trigger] });
    const drawNext = drawCards(server, { one: ONE.line });
    await settled();
    expect(cards()).toEqual(running);

    server.state.bindings = [];
    drawNext({ two: TWO.line });
    await settled();
    expect(only(server, "bindings.list")).toHaveLength(2);

    // As when the chat is scrolled away from it and back.
    drawNext({});
    drawNext({ two: TWO.line });
    await settled();
    expect(only(server, "bindings.list")).toHaveLength(2);
    expect(cards()).toEqual(["Set by call-2"]);
  });

  it("doesn't read it over and over while that fails", async () => {
    vi.useFakeTimers();
    const server = createServer({ bindings: [ONE.trigger] });
    const drawNext = drawCards(server, { one: ONE.line });
    await settled();
    expect(cards()).toEqual(running);

    const answer = Promise.withResolvers<void>();
    server.state.listAnswerHold = answer.promise;
    server.state.bindingsFailure = { kind: "not_found" };
    drawNext({ one: ONE.line, two: TWO.line });
    await settled();
    answer.resolve();
    await settled();
    expect(only(server, "bindings.list")).toHaveLength(2);
    expect(cards()).toEqual([...running, "Set by call-2"]);
  });
});
