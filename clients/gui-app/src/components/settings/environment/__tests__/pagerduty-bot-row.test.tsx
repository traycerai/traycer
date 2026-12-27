import {
  draw,
  listening,
  LINE,
  openBot,
  type Cloud,
  clock,
  AT,
  BOT_KEY,
  opening,
  BOT,
  botToPick,
} from "./pagerduty-bot-row-test-support";
import { setupConnectorUser } from "@/__tests__/connector-user";

import { act, screen, waitFor, within } from "@testing-library/react";

import { describe, expect, it } from "vitest";

import type { ConnectorReceivedEvent } from "@traycer/protocol/environment/connector-bot-settings";

import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";

import { connectorNamed, standingOf } from "./connector-list-test-support";

import { EVENTS_INSTALL_KEY } from "./environment-connectors-plain-row-fixtures";

const LAST_EVENT = { at: AT, deliveryId: "delivery-a" };

describe("where a PagerDuty bot's answers go", () => {
  it.each([
    {
      when: "the bot wrote where",
      provider: "pagerduty" as const,
      answers: { answers: "a note on the incident" },
      says: ["Answers: a note on the incident"],
    },
    {
      when: "it wrote nothing",
      provider: "pagerduty" as const,
      answers: { answers: null },
      says: ["Answers: in its chat"],
    },
    {
      when: "an older server leaves it out",
      provider: "pagerduty" as const,
      answers: {},
      says: [],
    },
    {
      when: "the service is Sentry",
      provider: "sentry" as const,
      answers: { answers: "a note on the incident" },
      says: [],
    },
  ])("is said right when $when", async ({ provider, answers, says }) => {
    await draw(
      {
        provider,
        bots: [
          listening({
            triggers: [{ bindingId: "binding-a", line: LINE, ...answers }],
          }),
        ],
      },
      null,
    );

    const bot = await openBot(provider === "sentry" ? "Sentry" : "PagerDuty");

    expect(
      within(bot)
        .queryAllByText(/^Answers:/u)
        .map((line) => line.textContent),
    ).toEqual(says);
  });
});

describe("what a bot received from PagerDuty", () => {
  const now = Date.now();
  const event = (
    over: Partial<ConnectorReceivedEvent>,
  ): ConnectorReceivedEvent => ({
    deliveryId: "delivery-a",
    at: new Date(now).toISOString(),
    title: "Checkout is failing",
    level: "high",
    place: "checkout-api",
    chatId: "thread-1",
    ...over,
  });
  const pages = {
    "": { received: [event({})], next: "cursor-2" },
    "cursor-2": {
      received: [
        event({
          deliveryId: "delivery-b",
          at: new Date(now - 24 * 60 * 60_000).toISOString(),
          title: "Queue is stuck",
          level: null,
          place: null,
          chatId: undefined,
        }),
      ],
      next: null,
    },
  };

  async function openReceived(shown: Cloud["pages"]) {
    const drawn = await draw(
      { bots: [listening({ lastEvent: LAST_EVENT })], pages: shown },
      null,
    );
    const bot = await openBot("PagerDuty");
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: `Last incident ${clock(AT)}` }),
    );
    const list = await screen.findByRole("dialog", {
      name: "What Build bot received",
    });
    await within(list).findAllByText("Checkout is failing");
    return { ...drawn, list };
  }

  it("lists a page at a time, with older ones until there are none", async () => {
    const { server, list } = await openReceived(pages);
    const rows = () =>
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    // An older server doesn't say what happened.
    const first = `${clock(new Date(now).toISOString())}Checkout is failingHigh · checkout-api`;
    expect(rows()).toEqual([first]);

    await setupConnectorUser().click(
      within(list).getByRole("button", { name: "Show older" }),
    );

    await within(list).findByText("Queue is stuck");
    expect(rows()).toEqual([first, "YesterdayQueue is stuck"]);
    expect(
      within(list).queryByRole("button", { name: "Show older" }),
    ).toBeNull();
    // A row whose chat this person can't open is no button.
    expect(
      within(list).getByText("Queue is stuck").closest("button"),
    ).toBeNull();
    const query = {
      ...BOT_KEY,
      environmentId: "env-a",
      provider: "pagerduty",
      installKey: EVENTS_INSTALL_KEY,
    };
    expect(server.sent("received.list")).toEqual([
      { op: "received.list", query },
      { op: "received.list", query: { ...query, before: "cursor-2" } },
    ]);
  });

  it("says what happened to an incident in each of its rows, in the words of a trigger", async () => {
    const kinds = [
      "incident.resolved",
      "incident.escalated",
      "incident.acknowledged",
      "incident.reopened",
      "incident.triggered",
    ];
    const { list } = await openReceived({
      "": {
        received: kinds.map((kind, index) =>
          event({ deliveryId: `delivery-${index}`, kind }),
        ),
        next: null,
      },
    });

    expect(
      within(list)
        .getAllByText(/ · checkout-api$/u)
        .map((line) => line.textContent),
    ).toEqual([
      "Resolved · High · checkout-api",
      "Escalated · High · checkout-api",
      "Acknowledged · High · checkout-api",
      "Reopened · High · checkout-api",
      "Triggered · High · checkout-api",
    ]);
  });

  it("says of missed incidents how many were still open when the bot was told, and of one alone what it was", async () => {
    const several = { title: "2 incidents", level: null, place: null };
    const { list } = await openReceived({
      "": {
        received: [
          event({ deliveryId: "delivery-1", missed: { count: 1, open: 1 } }),
          event({
            ...several,
            deliveryId: "delivery-2",
            missed: { count: 2, open: 1 },
          }),
          event({
            ...several,
            deliveryId: "delivery-3",
            missed: { count: 2, open: 0 },
          }),
          event({
            ...several,
            deliveryId: "delivery-4",
            missed: { count: 2, open: 2 },
          }),
        ],
        next: null,
      },
    });

    expect(
      within(list)
        .getAllByText(/^Missed/u)
        .map((line) => line.textContent),
    ).toEqual([
      "Missed · High · checkout-api",
      "Missed · 1 was still open",
      "Missed · all resolved",
      "Missed · 2 were still open",
    ]);
  });

  it("keeps paging when cleared incidents leave an empty page with a next cursor", async () => {
    const clearedPages = {
      "": { received: [], next: "cursor-cleared" },
      "cursor-cleared": pages[""],
      "cursor-2": pages["cursor-2"],
    };
    const drawn = await draw(
      { bots: [listening({ lastEvent: LAST_EVENT })], pages: clearedPages },
      null,
    );
    const bot = await openBot("PagerDuty");
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: `Last incident ${clock(AT)}` }),
    );
    const list = await screen.findByRole("dialog", {
      name: "What Build bot received",
    });

    await within(list).findByText("Checkout is failing");
    expect(within(list).queryByText("No incidents")).toBeNull();
    expect(
      within(list).getByRole("button", { name: "Show older" }),
    ).toBeTruthy();
    expect(drawn.server.sent("received.list")).toHaveLength(2);
  });

  it("opens the chat at the event a pressed row stands for", async () => {
    opening.chat = chatProjection("thread-1", {
      chatKind: "bot",
      userId: BOT.botOwnerKey,
      appearance: undefined,
    });
    const { list } = await openReceived(pages);

    await setupConnectorUser().click(
      within(list).getByRole("button", { name: /Checkout is failing/u }),
    );

    const jumps = useChatTranscriptJumpStore.getState().requestsByChatId;
    expect(jumps[chatTranscriptJumpKey("host-a", "thread-1")]?.target).toEqual({
      kind: "message",
      messageId: "delivery-a",
    });
  });
});

describe("a PagerDuty bot whose computer is off", () => {
  it("says since when, in place of the way to what it received", async () => {
    await draw(
      {
        bots: [
          listening({
            lastEvent: { ...LAST_EVENT, chatId: "thread-1" },
            computer: { name: "Sam's Mac", offSince: AT },
          }),
        ],
      },
      null,
    );

    const bot = await openBot("PagerDuty");

    expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme");
    expect(
      within(bot).getByText(`Sam's Mac is off since ${clock(AT)}`),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Last incident/u })).toBeNull();
  });

  it.each([
    {
      computers: ["Sam's Mac"],
      says: "Connected · Sam's Mac is off, 1 bot can't answer",
    },
    {
      computers: ["Sam's Mac", "Build box"],
      says: "Connected · 2 computers are off, 2 bots can't answer",
    },
  ])("is named on the closed row: $says", async ({ computers, says }) => {
    const bots = computers.map((computer, index) =>
      listening({
        botChatId: `chat-${index}`,
        computer: { name: computer, offSince: AT },
      }),
    );
    const { cloud, harness } = await draw({ bots }, null);

    await waitFor(() =>
      expect(standingOf(connectorNamed("PagerDuty"))).toBe(says),
    );
    expect(
      screen.getByText(says).closest(".text-warning-foreground"),
    ).not.toBeNull();

    cloud.bots = bots.map((bot) => ({
      ...bot,
      computer: { name: "Sam's Mac", offSince: null },
    }));
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme"),
    );
  });
});

describe("a paused PagerDuty bot", () => {
  const lines = ["binding-a", "binding-b"].map((bindingId) => ({
    bindingId,
    line: LINE,
    answers: null,
  }));
  const PAUSED = listening({
    paused: true,
    canEdit: true,
    triggers: lines,
    lastEvent: LAST_EVENT,
    computer: { name: "Sam's Mac", offSince: AT },
  });
  const buttons = (bot: HTMLElement): (string | null)[] =>
    within(bot)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));

  it("stays in the list, and says that it is paused in place of how incidents reach it", async () => {
    await draw({ bots: [PAUSED] }, null);

    const bot = await openBot("PagerDuty");

    expect(within(bot).getByText("Paused")).toBeTruthy();
    expect(within(bot).getAllByText(LINE)).toHaveLength(2);
    expect(buttons(bot)).toEqual(["Resume Build bot", "Edit Build bot"]);
    expect(
      within(bot).queryByText(/Last incident|is off since|^Answers:/u),
    ).toBeNull();
    // Nor does the row say of a paused bot that its computer keeps it silent.
    expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme");
  });

  it("goes on where it stands, with all its triggers, before the list is read again", async () => {
    const { cloud, server } = await draw(
      { bots: [{ ...PAUSED, computer: undefined }] },
      null,
    );
    const bot = await openBot("PagerDuty");
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    expect(
      await within(bot).findByRole("button", {
        name: `Last incident ${clock(AT)}`,
      }),
    ).toBeTruthy();
    expect(within(bot).queryByText("Paused")).toBeNull();
    expect(within(bot).queryByRole("button", { name: /Resume/u })).toBeNull();
    expect(document.activeElement).toBe(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );
    expect(
      server
        .sent("bindings.state")
        .map((request) => "write" in request && request.write),
    ).toMatchObject(
      lines.map(({ bindingId }) => ({ ...BOT_KEY, bindingId, paused: false })),
    );

    read.resolve();
    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(1),
    );
    expect(within(bot).queryByText("Paused")).toBeNull();
  });

  it("says a refused Resume failed, and takes the next press", async () => {
    const { cloud } = await draw(
      { bots: [PAUSED], refuseResume: ["binding-a", "binding-b"] },
      null,
    );
    const bot = await openBot("PagerDuty");
    const resume = within(bot).getByRole("button", {
      name: "Resume Build bot",
    });

    await setupConnectorUser().click(resume);

    expect(
      await within(bot).findByText("Couldn't resume. Try again."),
    ).toBeTruthy();
    expect(within(bot).queryByText("Paused")).toBeNull();

    cloud.refuseResume = [];
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    await waitFor(() =>
      expect(within(bot).queryByRole("button", { name: /Resume/u })).toBeNull(),
    );
    expect(within(bot).queryByText("Couldn't resume. Try again.")).toBeNull();
  });

  it("says that one of its triggers stayed paused, for as long as it does", async () => {
    const { cloud, harness, server } = await draw(
      {
        bots: [{ ...PAUSED, computer: undefined }],
        refuseResume: ["binding-b"],
      },
      null,
    );
    const bot = await openBot("PagerDuty");
    const reads = server.sent("usage.list").length;

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    expect(
      await within(bot).findByText("Couldn't resume 1 trigger"),
    ).toBeTruthy();
    // The next read names the running trigger alone.
    await waitFor(() => expect(within(bot).getAllByText(LINE)).toHaveLength(1));
    expect(server.sent("usage.list").length).toBeGreaterThan(reads);
    expect(within(bot).getByText("Couldn't resume 1 trigger")).toBeTruthy();
    expect(buttons(bot)).toEqual(["Edit Build bot"]);
    expect(document.activeElement).toBe(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );

    // It went on elsewhere, such as in the bot's own list of triggers.
    cloud.bots = [{ ...PAUSED, paused: undefined, computer: undefined }];
    await act(() => harness.queryClient.invalidateQueries());

    expect(
      await within(bot).findByRole("button", {
        name: `Last incident ${clock(AT)}`,
      }),
    ).toBeTruthy();
    expect(within(bot).queryByText(/Couldn't resume/u)).toBeNull();
  });

  it.each([
    {
      who: "a person who may not change it",
      given: { bots: [{ ...PAUSED, canEdit: false }] },
      left: [],
    },
    {
      who: "anyone while PagerDuty isn't connected",
      given: { bots: [PAUSED], accessEnded: true },
      left: ["Edit Build bot"],
    },
  ])("offers no Resume to $who", async ({ given, left }) => {
    await draw(given, null);

    const bot = await openBot("PagerDuty");

    expect(within(bot).getByText("Paused")).toBeTruthy();
    expect(
      within(bot)
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(left);
  });

  it("has its tick in Add a bot", async () => {
    await draw({ bots: [PAUSED] }, null);
    await openBot("PagerDuty");

    const bot = await botToPick("option");

    expect(within(bot).getByRole("img", { name: "Added" })).toBeTruthy();
    expect(bot.getAttribute("aria-disabled")).toBe("true");
  });

  it("is named among the bots a Disconnect stops", async () => {
    await draw({ bots: [PAUSED] }, null);
    await screen.findByRole("button", { name: "1 bot" });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "More for PagerDuty" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("menuitem", { name: "Disconnect for Acme" }),
    );

    expect(
      within(await screen.findByRole("dialog")).getByText(BOT.title),
    ).toBeTruthy();
  });
});
