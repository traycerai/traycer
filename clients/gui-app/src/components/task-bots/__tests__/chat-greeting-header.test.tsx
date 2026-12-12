import { use, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { ChatGreetingHeader } from "../intro-conversation";

const CHAT_ID = "chat-greeting-header";
/** Earlier today, so the greeting's day reads "Today" at any hour of the run. */
const GREETED_AT = new Date().setHours(0, 1, 0, 0);

function TimelineHeader(): ReactNode {
  return use(ChatTimelineHeaderContext);
}

function renderGreeting(hidden: boolean): void {
  recordChatGreeting({
    chatId: CHAT_ID,
    taskId: "task-greeting-header",
    script: "task",
    mode: "fixed",
    at: GREETED_AT,
    opensInTabId: null,
  });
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
