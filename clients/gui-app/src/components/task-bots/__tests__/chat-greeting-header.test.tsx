import { use, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import { ChatGreetingHeader } from "../intro-conversation";

const CHAT_ID = "chat-greeting-header";
/** Earlier today, so the greeting's day reads "Today" at any hour of the run. */
const GREETED_AT = new Date().setHours(0, 1, 0, 0);

function TimelineHeader(): ReactNode {
  return use(ChatTimelineHeaderContext);
}

function recordGreeting(script: "task" | "bot", mode: "fixed" | "none"): void {
  recordChatGreeting({
    chatId: CHAT_ID,
    taskId: "task-greeting-header",
    script,
    mode,
    at: GREETED_AT,
    opensInTabId: null,
  });
}

function renderGreeting(hidden: boolean): void {
  recordGreeting("task", "fixed");
  render(
    <LayoutOverrideContext
      value={hidden ? { values: { timestamps: { shown: "hidden" } } } : {}}
    >
      <ChatGreetingHeader chatId={CHAT_ID} hasMessages>
        <TimelineHeader />
      </ChatGreetingHeader>
    </LayoutOverrideContext>,
  );
}

describe("the greeting above a bot's first message", () => {
  afterEach(cleanup);

  it("reads its day and its clock while message times are shown", () => {
    renderGreeting(false);

    const intro = screen.getByTestId("chat-greeting-intro");
    expect(intro.textContent).toContain(
      `Today ${courierClockLabel(GREETED_AT)}`,
    );
  });

  it("keeps its day and drops its clock while message times are hidden", () => {
    renderGreeting(true);

    const intro = screen.getByTestId("chat-greeting-intro");
    expect(intro.textContent).toContain("Today");
    expect(intro.textContent).not.toContain(courierClockLabel(GREETED_AT));
  });
});

describe("the greeting of a bot added to a task", () => {
  afterEach(cleanup);

  function renderBot(hasMessages: boolean): (hasMessages: boolean) => void {
    const tree = (shown: boolean): ReactNode => (
      <ChatGreetingHeader chatId={CHAT_ID} hasMessages={shown}>
        <TimelineHeader />
      </ChatGreetingHeader>
    );
    const { rerender } = render(tree(hasMessages));
    return (shown) => {
      rerender(tree(shown));
    };
  }

  it("is drawn above the first message of a chat that already has messages", () => {
    recordGreeting("bot", "fixed");

    renderBot(true);

    expect(screen.getByTestId("chat-greeting-intro")).toBeTruthy();
    expect(readChatGreeting(CHAT_ID)?.mode).toBe("fixed");
  });

  it("is drawn no more once the chat that loaded empty gets its first message", () => {
    recordGreeting("bot", "fixed");
    const loaded = renderBot(false);

    expect(readChatGreeting(CHAT_ID)?.mode).toBe("none");
    loaded(true);

    expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
  });

  it("is not drawn for a bot recorded as greeting with nothing", () => {
    recordGreeting("bot", "none");

    renderBot(true);

    expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
  });

  it("leaves a task's greeting drawn above a chat that loaded empty", () => {
    recordGreeting("task", "fixed");

    renderBot(false);

    expect(readChatGreeting(CHAT_ID)?.mode).toBe("fixed");
  });
});
