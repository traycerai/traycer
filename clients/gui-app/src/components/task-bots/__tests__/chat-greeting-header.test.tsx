import { Profiler, use, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import type { TranscriptOpening } from "@/lib/bots-in-tasks/bot-greeting-row";
import { DrawnGreetingAtContext } from "../drawn-greeting-context";
import { ChatGreetingHeader } from "../intro-conversation";
import { NEW_FACTORY_SCRIPT } from "../intro-scripts";

const CHAT_ID = "chat-greeting-header";
const TASK_ID = "task-greeting-header";
/** Earlier today, so the greeting's day reads "Today" at any hour of the run. */
const GREETED_AT = new Date().setHours(0, 1, 0, 0);

function TimelineHeader(): ReactNode {
  return use(ChatTimelineHeaderContext);
}

function recordGreeting(
  script: "task" | "bot" | "factory",
  mode: "fixed" | "none",
  taskId: string,
): void {
  recordChatGreeting({
    chatId: CHAT_ID,
    taskId,
    script,
    mode,
    at: GREETED_AT,
  });
}

function renderGreeting(hidden: boolean): void {
  recordGreeting("task", "fixed", TASK_ID);
  render(
    <LayoutOverrideContext
      value={hidden ? { values: { timestamps: { shown: "hidden" } } } : {}}
    >
      <ChatGreetingHeader taskId={TASK_ID} chatId={CHAT_ID} opening="other">
        <TimelineHeader />
      </ChatGreetingHeader>
    </LayoutOverrideContext>,
  );
}

describe("the greeting above a bot's first message", () => {
  afterEach(cleanup);

  it("reads the latest greeting on entry without updating the disabled header", () => {
    const painted = vi.fn();
    const view = (enabled: boolean) => (
      <Profiler id="greeting" onRender={painted}>
        <ChatGreetingHeader
          taskId={TASK_ID}
          chatId={CHAT_ID}
          enabled={enabled}
          opening="other"
        >
          <TimelineHeader />
        </ChatGreetingHeader>
      </Profiler>
    );
    recordGreeting("task", "fixed", TASK_ID);
    const ui = render(view(false));
    painted.mockClear();
    act(() => recordGreeting("factory", "fixed", TASK_ID));
    expect(painted).not.toHaveBeenCalled();
    ui.rerender(view(true));
    expect(screen.getByTestId("chat-greeting-intro").textContent).toContain(
      NEW_FACTORY_SCRIPT.greeting,
    );
    ui.rerender(view(false));
    painted.mockClear();
    act(() => recordGreeting("task", "fixed", TASK_ID));
    expect(painted).not.toHaveBeenCalled();
  });

  it("draws the factory's greeting for a chat already created as a factory", () => {
    recordGreeting("factory", "fixed", TASK_ID);
    render(
      <ChatGreetingHeader taskId={TASK_ID} chatId={CHAT_ID} opening="other">
        <TimelineHeader />
      </ChatGreetingHeader>,
    );

    const intro = screen.getByTestId("chat-greeting-intro");
    expect(intro.textContent).toContain(NEW_FACTORY_SCRIPT.greeting);
  });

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

function DrawnAt(): ReactNode {
  return (
    <output data-testid="drawn-at">
      {String(use(DrawnGreetingAtContext))}
    </output>
  );
}

describe("the greeting of a bot added to a task", () => {
  afterEach(cleanup);

  function renderBot(opening: TranscriptOpening, taskId: string): void {
    render(
      <ChatGreetingHeader taskId={taskId} chatId={CHAT_ID} opening={opening}>
        <TimelineHeader />
        <DrawnAt />
      </ChatGreetingHeader>,
    );
  }

  it("is drawn above the first message of a chat that opens with an ordinary row, and says when it was sent", () => {
    recordGreeting("bot", "fixed", TASK_ID);

    renderBot("other", TASK_ID);

    expect(screen.getByTestId("chat-greeting-intro")).toBeTruthy();
    expect(screen.getByTestId("drawn-at").textContent).toBe(String(GREETED_AT));
  });

  it.each(["empty", "greeting", "unknown"] as const)(
    "is not drawn over a transcript that opens as %s, and no day is taken from it",
    (opening) => {
      recordGreeting("bot", "fixed", TASK_ID);

      renderBot(opening, TASK_ID);

      expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
      expect(screen.getByTestId("drawn-at").textContent).toBe("null");
    },
  );

  it("is not drawn for a record of another task under the same chat id", () => {
    recordGreeting("bot", "fixed", "another-task");

    renderBot("other", TASK_ID);

    expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
    expect(screen.getByTestId("drawn-at").textContent).toBe("null");
  });

  it("is not drawn for a bot recorded as greeting with nothing", () => {
    recordGreeting("bot", "none", TASK_ID);

    renderBot("other", TASK_ID);

    expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
    expect(screen.getByTestId("drawn-at").textContent).toBe("null");
  });

  it("writes nothing to the record it reads, even over an empty transcript", () => {
    recordGreeting("bot", "fixed", TASK_ID);

    renderBot("empty", TASK_ID);

    expect(readChatGreeting(CHAT_ID)?.mode).toBe("fixed");
  });
});
