import "../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalEvent } from "@/components/chat/external-sender-label";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatAbsoluteDateTime, formatClockTime } from "@/lib/relative-time";
import type { OpenLink } from "@/lib/links/open-link";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { plainUserMessage, render } from "./chat-message-user-body-fixtures";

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

const MISSED_URL = "https://sentry.example/issues/43";

const FIRST_AT = new Date(2026, 11, 25, 9, 10).getTime();

function batchMessage(firstAt: number, lastAt: number): ChatMessageModel {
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
          content: [
            { type: "text", text: `${MESSAGE_TEXT} ` },
            {
              type: "text",
              text: "CHECKOUT-43",
              marks: [{ type: "link", attrs: { href: MISSED_URL } }],
            },
          ],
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

afterEach(() => {
  cleanup();
  openLink.mockClear();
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
      "markdown",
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

  it("copies the message's whole text from the card's Copy button", async () => {
    const user = userEvent.setup();
    draw(eventMessage(EVENT));

    await user.click(screen.getByRole("button", { name: "Copy message" }));

    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe(MESSAGE_TEXT);
    });
  });
});

describe("<UserMessageBody /> on one message about several events", () => {
  const LATER = new Date(2026, 11, 25, 11, 40).getTime();
  const NEXT_DAY = new Date(2026, 11, 26, 11, 40).getTime();

  it("stands closed as one line with the first and last times", () => {
    draw(batchMessage(FIRST_AT, LATER));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatClockTime(FIRST_AT)} to ${formatClockTime(LATER)}`,
    );
    expect(batchButton().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(MESSAGE_TEXT, { exact: false })).toBeNull();
    expect(screen.queryByTestId("external-event")).toBeNull();
  });

  it("opens to the message's text and links on a press, and closes on the next", () => {
    draw(batchMessage(FIRST_AT, LATER));

    fireEvent.click(batchButton());

    screen.getByText(MESSAGE_TEXT, { exact: false });
    expect(screen.getByRole("link").getAttribute("href")).toBe(MISSED_URL);
    expect(batchButton().getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(batchButton());

    expect(screen.queryByText(MESSAGE_TEXT, { exact: false })).toBeNull();
    expect(batchButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("dates both ends when they fall on different days", () => {
    draw(batchMessage(FIRST_AT, NEXT_DAY));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatAbsoluteDateTime(FIRST_AT)} to ${formatAbsoluteDateTime(NEXT_DAY)}`,
    );
  });

  it("gives one time when both ends fall in the same minute", () => {
    draw(batchMessage(FIRST_AT, FIRST_AT + 40_000));

    expect(batchButton().textContent).toBe(
      `4 issues · ${formatClockTime(FIRST_AT)}`,
    );
  });
});
