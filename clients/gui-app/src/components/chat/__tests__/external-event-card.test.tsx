import "../../../../__tests__/test-browser-apis";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { triedEventContent } from "@traycer/protocol/host/courier/tried-event";
import type { ExternalEvent } from "@/components/chat/external-sender-label";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  buildChatFindRows,
  chatFindMessageContentUnitId,
} from "@/components/chat/chat-find-projection";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { PLAIN_FIND_RENDERING } from "./chat-find-rendering-fixture";
import { tryEventPrompt } from "@/components/chat/segments/past-events";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
} from "@/components/courier/courier-time-label";
import { formatAbsoluteDateTime, formatClockTime } from "@/lib/relative-time";
import type { OpenLink } from "@/lib/links/open-link";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  MARKS,
  plainUserMessage,
  render,
  SENT_AT,
} from "./chat-message-user-body-fixtures";
import {
  INCIDENT,
  incidentMessage,
  listedIncident,
  MISSED_TEXT,
  missedMessage,
  recentIncidents,
} from "./incident-fixtures";

const openLink = vi.hoisted(() => vi.fn<OpenLink>(() => Promise.resolve()));

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

const MESSAGE_TEXT = "Sentry issue CHECKOUT-42 was created, with its stack.";

const EVENT: ExternalEvent = {
  title: "TypeError: total is undefined",
  url: "https://sentry.example/issues/42",
  reference: "CHECKOUT-42",
  facts: ["Issue created", "Error", "checkout-web"],
  triggers: [],
  batch: null,
};

const FIRST_AT = new Date(2026, 11, 25, 9, 10).getTime();

const REFUSED_URL = "https://acme.sentry.io/issues/43";
const TIMED_OUT_URL = "https://acme.sentry.io/issues/44";
const REFUSED_LINE = `CHECKOUT-43 · Error · Payment was refused ${REFUSED_URL}`;
const TIMED_OUT_LINE = `CHECKOUT-44 · Error · Request timed out ${TIMED_OUT_URL}`;

/** As the computer sends it: one text, with a line break between the events. */
function batchMessage(
  firstAt: number,
  lastAt: number,
  lines: ReadonlyArray<string>,
): ChatMessageModel {
  return {
    ...eventMessage({
      ...EVENT,
      title: "4 issues",
      url: null,
      facts: [],
      batch: { count: 4, firstAt, lastAt },
    }),
    structuredContent: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: lines.join("\n") }],
        },
      ],
    },
  };
}

function batchButton(): HTMLElement {
  return screen.getByRole("button", { name: /^4 issues/ });
}

function eventMessage(event: ExternalEvent | undefined): ChatMessageModel {
  return {
    ...plainUserMessage(MESSAGE_TEXT),
    structuredContent: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: MESSAGE_TEXT }],
        },
      ],
    },
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event,
    },
  };
}

function draw(message: ChatMessageModel): void {
  render(
    <TooltipProvider>
      <UserMessageBody actions={null} message={message} />
    </TooltipProvider>,
  );
}

function drawInBotChat(message: ChatMessageModel): void {
  render(
    <TooltipProvider>
      <ChatTitleKindContext value="bot">
        <UserMessageBody actions={null} message={message} />
      </ChatTitleKindContext>
    </TooltipProvider>,
  );
}

/** Draws `message` as a chat with times on or hidden in Layout settings. */
function drawStamped(
  message: ChatMessageModel,
  view: { readonly bubbles: boolean; readonly hidden: boolean },
): void {
  render(
    <TooltipProvider>
      <LayoutOverrideContext
        value={
          view.hidden ? { values: { timestamps: { shown: "hidden" } } } : {}
        }
      >
        {/* Only a bot's conversation has marks. */}
        <CourierThreadContext value={view.bubbles ? MARKS : null}>
          <CourierSkinContext value={view.bubbles}>
            <QueryClientProvider client={new QueryClient()}>
              <UserMessageBody actions={null} message={message} />
            </QueryClientProvider>
          </CourierSkinContext>
        </CourierThreadContext>
      </LayoutOverrideContext>
    </TooltipProvider>,
  );
}

/** The part of the card whose words Find counts. */
function countedPart(message: ChatMessageModel): HTMLElement {
  const part = queryMountedChatFindUnit(
    document.body,
    chatFindMessageContentUnitId(message.id),
  );
  if (part === null) throw new Error("The card has no part that Find counts");
  return part;
}

afterEach(() => {
  cleanup();
  openLink.mockClear();
});

describe("outside message links", () => {
  it.each([true, false])(
    "opens written web addresses without changing the text (bubbles=%s)",
    (bubbles) => {
      const url = "https://example.org/Help_(desk)?a=1&b=2";
      const other = "http://example.org/items/42";
      const text = `See (${url}), then ${other}. Keep javascript:alert(1) as text.`;
      const message: ChatMessageModel = {
        ...plainUserMessage(text),
        externalMessage: {
          sender: { displayName: "Maya", provider: "discord" },
          replyable: false,
          late: false,
        },
        structuredContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      };
      drawStamped(message, { bubbles, hidden: false });
      expect(countedPart(message).textContent).toContain(text);
      const links = screen.queryAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual([
        url,
        other,
      ]);
      fireEvent.click(links[0]);
      expect(openLink).toHaveBeenCalledWith(url, "markdown", expect.anything());
    },
  );

  const task = "https://example.org/tasks/17";
  it.each([
    [`Read “${task}” today.`, task],
    ["Open `" + task + "`", task],
    ["See `" + task + "` for details.", task],
    ["``" + task + "``", task],
    [`See [${task}] for details.`, task],
    [`请看：${task}。下一条`, task],
    [`‘${task}’`, task],
    [`{${task}}！`, task],
    [`[{${task}/(a)[b]{c}}].`, task + "/(a)[b]{c}"],
    ["[http://[::1]:3000/]", "http://[::1]:3000/"],
    ["http://[::1]", "http://[::1]"],
    [task + "\u202erest", task],
    [task + "\u2069.", task],
    ["\u2066" + task + "\u200fשלום", task],
    ["رابط " + task + "\u061c", task],
  ])("opens only the address in %s", (text, href) => {
    const message = {
      ...eventMessage(undefined),
      structuredContent: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    };
    draw(message);
    expect(countedPart(message).textContent).toContain(text);
    fireEvent.click(screen.getByRole("link"));
    expect(openLink).toHaveBeenCalledWith(href, "markdown", expect.anything());
  });

  it("links prose inside lists and quotes but skips code blocks", () => {
    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const code = "https://example.org/snippet";
    draw({
      ...eventMessage(undefined),
      structuredContent: {
        type: "doc",
        content: [
          ...["bulletList", "orderedList"].map((type) => ({
            type,
            content: [
              { type: "listItem", content: [paragraph(task + "/" + type)] },
            ],
          })),
          { type: "blockquote", content: [paragraph(task)] },
          { type: "codeBlock", content: [{ type: "text", text: code }] },
        ],
      },
    });
    expect(screen.getByText(code).closest("a")).toBeNull();
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual([task + "/bulletList", task + "/orderedList", task]);
  });

  it("leaves an existing link and inline code alone", () => {
    const url = "https://example.org/already";
    const code = "https://example.org/code";
    draw({
      ...eventMessage(undefined),
      structuredContent: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: url,
                marks: [{ type: "link", attrs: { href: url } }],
              },
              { type: "text", text: code, marks: [{ type: "code" }] },
            ],
          },
        ],
      },
    });
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      [url],
    );
    expect(screen.getByText(code).closest("a")).toBeNull();
  });
});

describe("<UserMessageBody /> on an event a trigger brought", () => {
  it("draws the title and the joined facts as plain text", () => {
    const title = "**bold** [link](https://evil.example) <img src=x>";
    draw(eventMessage({ ...EVENT, title }));

    const titleLine = screen.getByText(title);
    expect(titleLine.childElementCount).toBe(0);
    screen.getByText("Issue created · Error · checkout-web");
    const card = screen.getByTestId("external-event");
    expect(card.querySelector("a, b, strong, img[src='x']")).toBeNull();
    expect(screen.queryByText(MESSAGE_TEXT)).toBeNull();
  });

  it("passes the event's address to the app's link opener", () => {
    draw(eventMessage(EVENT));

    fireEvent.click(screen.getByRole("button", { name: "Open in Sentry" }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://sentry.example/issues/42",
      "service",
      expect.anything(),
    );
  });

  it.each([
    { name: "no address", url: null },
    { name: "an http address", url: "http://sentry.example/issues/42" },
    { name: "a script address", url: "javascript:alert(1)" },
  ])("offers no way to open $name", ({ url }) => {
    draw(eventMessage({ ...EVENT, url }));

    screen.getByTestId("external-event");
    expect(screen.queryByRole("button", { name: "Open in Sentry" })).toBeNull();
  });

  it.each([
    { name: "no event", event: undefined },
    { name: "a blank title", event: { ...EVENT, title: "   " } },
    {
      name: "a title of control characters",
      event: { ...EVENT, title: "\u0001\u0007\u009f" },
    },
  ])("draws the message's text, and no card, for $name", ({ event }) => {
    draw(eventMessage(event));

    screen.getByText(MESSAGE_TEXT);
    expect(screen.queryByTestId("external-event")).toBeNull();
  });

  it("ends the facts line with its time in the Detailed view and a worker's chat, outside Find's words", () => {
    const message = { ...eventMessage(EVENT), createdAt: SENT_AT };
    drawStamped(message, { bubbles: false, hidden: false });

    const time = screen.getByTestId("chat-message-timestamp");
    expect(time.getAttribute("datetime")).toBe(new Date(SENT_AT).toISOString());
    const facts = "Issue created · Error · checkout-web";
    expect(screen.getByText(facts).parentElement?.lastElementChild).toBe(
      time.closest("[data-find-skip]"),
    );
    const counted = countedPart(message);
    for (const words of [EVENT.title, facts]) {
      expect(drawnTextMatches(counted, words, false)).toHaveLength(1);
    }
    expect(drawnTextMatches(counted, time.textContent, false)).toEqual([]);
    const [row] = buildChatFindRows(
      [message],
      "external-event-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    );
    expect(
      row.units.find(
        (unit) => unit.unitId === chatFindMessageContentUnitId(message.id),
      )?.text,
    ).toBe(`${EVENT.title}\n${facts}`);
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
  });

  it("gives its time in the card's corner in a bot's conversation", () => {
    const message = eventMessage(EVENT);
    drawStamped(message, { bubbles: true, hidden: false });

    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.textContent).toBe(courierBubbleTimeLabel(SENT_AT, Date.now()));
    expect(screen.getByTestId("external-event").contains(stamp)).toBe(true);
    expect(countedPart(message).contains(stamp)).toBe(false);
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
  });

  it.each([
    { view: "the Detailed view", bubbles: false },
    { view: "a bot's conversation", bubbles: true },
  ])("gives no time in $view where Layout hides times", ({ bubbles }) => {
    drawStamped(eventMessage(EVENT), { bubbles, hidden: true });

    expect(
      screen.getByTestId("external-event").querySelector("time"),
    ).toBeNull();
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
  });

  it("copies the message's whole text from the card's Copy button", async () => {
    const user = userEvent.setup();
    draw(eventMessage(EVENT));

    await user.click(screen.getByRole("button", { name: "Copy message" }));

    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe(MESSAGE_TEXT);
    });
  });
});

describe("<UserMessageBody /> on a PagerDuty incident", () => {
  const FACTS = `Incident triggered · ${courierClockLabel(SENT_AT)} · High · checkout-api`;

  it.each([
    { view: "the Detailed view", bubbles: false },
    { view: "a bot's conversation", bubbles: true },
  ])("gives its time once, among the facts, in $view", ({ bubbles }) => {
    drawStamped(incidentMessage(1, SENT_AT, INCIDENT), {
      bubbles,
      hidden: false,
    });

    screen.getByText(INCIDENT.title);
    screen.getByText(FACTS);
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
  });

  const NEXT_DAY = new Date(SENT_AT).setDate(new Date(SENT_AT).getDate() + 1);
  const NEXT_WEEK = new Date(SENT_AT).setDate(new Date(SENT_AT).getDate() + 7);

  it.each([
    {
      name: "is resolved",
      state: { resolved: true, at: SENT_AT + 60_000 },
      words: `Resolved at ${courierClockLabel(SENT_AT + 60_000)} · `,
    },
    {
      name: "is open again",
      state: { resolved: false, at: SENT_AT + 60_000 },
      words: `Reopened at ${courierClockLabel(SENT_AT + 60_000)} · `,
    },
    {
      name: "was resolved the day after",
      state: { resolved: true, at: NEXT_DAY },
      words: `Resolved at ${courierClockLabel(NEXT_DAY)}, ${new Date(NEXT_DAY).toLocaleDateString(undefined, { weekday: "long" })} · `,
    },
    {
      name: "was resolved a week after",
      state: { resolved: true, at: NEXT_WEEK },
      words: `Resolved at ${courierClockLabel(NEXT_WEEK)}, ${new Date(NEXT_WEEK).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · `,
    },
    {
      name: "had been resolved before this",
      state: { resolved: true, at: SENT_AT - 60_000 },
      words: "",
    },
  ])("says after the time that the incident $name", ({ state, words }) => {
    drawInBotChat(incidentMessage(1, SENT_AT, { ...INCIDENT, state }));

    screen.getByText(
      `Incident triggered · ${courierClockLabel(SENT_AT)} · ${words}High · checkout-api`,
    );
  });

  it("opens the incident, and names no trigger in the bot's own chat", () => {
    drawInBotChat(incidentMessage(1, SENT_AT, INCIDENT));

    fireEvent.click(screen.getByRole("button", { name: "Open in PagerDuty" }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      INCIDENT.url,
      "service",
      expect.anything(),
    );
    expect(screen.queryByText(/^Trigger/)).toBeNull();
  });

  it("draws the past incident a person's message has the bot try, in place of its words", () => {
    const [incident] = recentIncidents(Date.now()).events;
    const tried = { ...incident, provider: "pagerduty" };
    const words = tryEventPrompt(tried);
    drawInBotChat({
      ...plainUserMessage(words),
      structuredContent: triedEventContent(tried, words),
    });

    screen.getByRole("group", { name: "Trying a past incident" });
    screen.getByText("Payments webhook retries");
    screen.getByText(
      `Trying a past incident · Yesterday ${courierClockLabel(incident.at)} · High · payments`,
    );
    expect(screen.queryByText("page nobody", { exact: false })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open in PagerDuty" }));
    expect(openLink.mock.calls[0]?.[0]).toBe(incident.url);
  });
});

describe("<UserMessageBody /> on one message about several events", () => {
  const LATER = new Date(2026, 11, 25, 11, 40).getTime();
  const NEXT_DAY = new Date(2026, 11, 26, 11, 40).getTime();

  const LINES = [REFUSED_LINE, TIMED_OUT_LINE];

  function drawOpened(lines: ReadonlyArray<string>): void {
    draw(batchMessage(FIRST_AT, LATER, lines));
    fireEvent.click(batchButton());
  }

  function paragraphTexts(): ReadonlyArray<string> {
    return Array.from(document.querySelectorAll("p"), (p) => p.textContent);
  }

  it("stands closed as one line with the first and last times", () => {
    draw(batchMessage(FIRST_AT, LATER, LINES));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatClockTime(FIRST_AT)} to ${formatClockTime(LATER)}`,
    );
    expect(batchButton().getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.queryByText("Payment was refused", { exact: false }),
    ).toBeNull();
    expect(screen.queryByTestId("external-event")).toBeNull();
  });

  it.each([
    { view: "the Detailed view", bubbles: false },
    { view: "a bot's conversation", bubbles: true },
  ])("adds no other time to the line in $view", ({ bubbles }) => {
    drawStamped(batchMessage(FIRST_AT, LATER, LINES), {
      bubbles,
      hidden: false,
    });

    batchButton();
    expect(document.querySelector("time")).toBeNull();
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
  });

  it("opens to a paragraph for each line on a press, and closes on the next", () => {
    drawOpened(LINES);

    expect(paragraphTexts()).toEqual(LINES);
    expect(batchButton().getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(batchButton());

    expect(paragraphTexts()).toEqual([]);
    expect(batchButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("passes an issue's address to the app's link opener", () => {
    drawOpened(LINES);

    fireEvent.click(screen.getByRole("link", { name: TIMED_OUT_URL }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      TIMED_OUT_URL,
      "markdown",
      expect.anything(),
    );
  });

  it("leaves an address inside an issue's title as plain text", () => {
    const line = `CHECKOUT-43 · Error · Refused, see https://pay.example/help ${REFUSED_URL}`;
    drawOpened([line]);

    expect(paragraphTexts()).toEqual([line]);
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual([REFUSED_URL]);
  });

  it.each([
    "https://acme.sentry.io.evil.example/x",
    "https://evil.example/acme.sentry.io",
    "http://acme.sentry.io/issues/1",
    "https://a.b.sentry.io/x",
    "http://acme.pagerduty.com/incidents/Q1",
    "https://acme.pagerduty.com.evil.example/incidents/Q1",
    "https://evilpagerduty.com/incidents/Q1",
    "https://acme@evil.example/pagerduty.com",
    `${REFUSED_URL} was seen again`,
  ])("makes no link where a line ends on %s", (ending) => {
    const line = `CHECKOUT-43 · Error · Payment was refused ${ending}`;
    drawOpened([line]);

    expect(paragraphTexts()).toEqual([line]);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([
    "https://sentry.io/organizations/acme/issues/43/",
    "https://pagerduty.com/incidents/Q1",
    "https://acme.pagerduty.com/incidents/Q1",
    "https://acme.eu.pagerduty.com/incidents/Q1",
  ])("links %s at the end of a line", (address) => {
    drawOpened([`CHECKOUT-43 · Error · Payment was refused ${address}`]);

    expect(screen.getByRole("link").getAttribute("href")).toBe(address);
  });

  it("dates both ends when they fall on different days", () => {
    draw(batchMessage(FIRST_AT, NEXT_DAY, LINES));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatAbsoluteDateTime(FIRST_AT)} to ${formatAbsoluteDateTime(NEXT_DAY)}`,
    );
  });

  it("gives one time when both ends fall in the same minute", () => {
    draw(batchMessage(FIRST_AT, FIRST_AT + 40_000, LINES));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatClockTime(FIRST_AT)}`,
    );
  });
});

describe("<UserMessageBody /> on missed incidents", () => {
  const today = (hour: number, minute: number) =>
    new Date().setHours(hour, minute, 0, 0);
  const BEGAN = today(7, 48);
  const RESOLVED = listedIncident(28, today(4, 12), today(4, 40));

  function openCard() {
    return screen.queryByRole("group", {
      name: "PagerDuty incidents still open",
    });
  }

  function resolvedLine(): HTMLElement {
    return screen.getByRole("button", { name: /^\d+ incidents?/ });
  }

  it("draws a card of the one still open, over one line of the rest", () => {
    const open = listedIncident(27, BEGAN, null);
    drawInBotChat(missedMessage(1, Date.now(), [open, RESOLVED], 2));

    const card = within(screen.getByTestId("external-event"));
    card.getByText("Incident 27");
    card.getByText(`${courierClockLabel(BEGAN)} · Still open · payments`);
    fireEvent.click(
      card.getByRole("button", { name: "Open Incident 27 in PagerDuty" }),
    );
    expect(openLink.mock.calls[0]?.[0]).toBe(open.url);
    expect(resolvedLine().textContent).toBe(
      `1 incident · ${courierClockLabel(RESOLVED.at)}`,
    );
    expect(resolvedLine().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Incident 28")).toBeNull();
    expect(screen.queryByText(MISSED_TEXT, { exact: false })).toBeNull();
  });

  it("opens the line to the resolved ones, not to what the bot was given", () => {
    const unknown = listedIncident(29, today(5, 0), null);
    drawInBotChat(
      missedMessage(
        1,
        Date.now(),
        [RESOLVED, { ...unknown, state: { resolved: true, at: null } }],
        2,
      ),
    );

    expect(openCard()).toBeNull();
    expect(resolvedLine().textContent).toBe(
      `2 incidents · ${courierClockLabel(RESOLVED.at)} to ${courierClockLabel(unknown.at)}`,
    );
    fireEvent.click(resolvedLine());

    const card = within(
      screen.getByRole("group", { name: "Resolved PagerDuty incidents" }),
    );
    card.getByText("Incident 28");
    card.getByText(
      `${courierClockLabel(RESOLVED.at)} · Resolved at ${courierClockLabel(today(4, 40))} · payments`,
    );
    card.getByText(`${courierClockLabel(unknown.at)} · Resolved · payments`);
    expect(screen.queryByText(MISSED_TEXT, { exact: false })).toBeNull();
  });

  it("names three open ones and counts the others", () => {
    const open = [0, 1, 2, 3, 4].map((minute) =>
      listedIncident(30 + minute, today(14, 20 + minute), null),
    );
    drawInBotChat(missedMessage(1, Date.now(), open.toReversed(), 5));

    const card = within(screen.getByTestId("external-event"));
    expect(
      card.getAllByText(/^Incident \d+$/).map(({ textContent }) => textContent),
    ).toEqual(["Incident 30", "Incident 31", "Incident 32"]);
    card.getByText(
      `2 more incidents, ${courierClockLabel(today(14, 23))} to ${courierClockLabel(today(14, 24))}`,
    );
    expect(screen.queryByRole("button", { name: /^\d+ incident/ })).toBeNull();
  });

  it("counts the ones the message doesn't list", () => {
    drawInBotChat(
      missedMessage(1, Date.now(), [listedIncident(27, BEGAN, null)], 12),
    );

    within(screen.getByTestId("external-event")).getByText("11 more incidents");
  });

  it.each([
    {
      name: "all open",
      open: 120,
      since: 0,
      more: /^117 more incidents/,
      line: null,
    },
    {
      name: "all open, with a listed one resolved since",
      open: 120,
      since: 1,
      more: /^116 more incidents/,
      line: /^1 incident · /,
    },
    {
      name: "all open, with every listed one resolved since",
      open: 120,
      since: 100,
      more: /^20 more incidents$/,
      line: /^100 incidents · /,
    },
    {
      name: "resolved but for the listed ones",
      open: 100,
      since: 0,
      more: /^97 more incidents/,
      line: /^20 incidents$/,
    },
    {
      name: "not known to be open, with a listed one resolved since",
      open: undefined,
      since: 1,
      more: /^116 more incidents/,
      line: /^1 incident · /,
    },
  ])(
    "counts 20 of 120 it doesn't list as they stood when told: $name",
    ({ open, since, more, line }) => {
      const listed = Array.from({ length: 100 }, (_, index) => {
        const at = BEGAN + index * 60_000;
        return listedIncident(index, at, index < since ? at + 30_000 : null);
      });
      drawInBotChat(
        incidentMessage(1, Date.now(), {
          title: "120 incidents",
          url: null,
          reference: null,
          facts: [],
          triggers: [],
          batch: {
            count: 120,
            open,
            firstAt: BEGAN,
            lastAt: BEGAN + 7_200_000,
          },
          incidents: listed,
        }),
      );

      expect(openCard()).not.toBeNull();
      screen.getByText(more);
      if (line === null)
        expect(
          screen.queryByRole("button", { name: /^\d+ incident/ }),
        ).toBeNull();
      else expect(resolvedLine().textContent).toMatch(line);
    },
  );

  it("lets Find search the incidents' titles and not what the bot was given", () => {
    const [row] = buildChatFindRows(
      [
        missedMessage(
          1,
          Date.now(),
          [listedIncident(27, BEGAN, null), RESOLVED],
          2,
        ),
      ],
      "missed-incidents-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    );

    expect(row.units.map(({ text }) => text)).toEqual([
      "Incident 27",
      `1 incident · ${courierClockLabel(RESOLVED.at)}`,
      "Incident 28",
    ]);
  });
});
