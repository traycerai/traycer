import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import { CourierThreadProvider } from "@/components/courier/courier-thread-provider";
import { ChatGreetingHeader } from "@/components/task-bots/intro-conversation";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  forgetChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";

/**
 * The Today line above a bot's first message, over the real fixed-greeting
 * header and the real thread provider: it is dropped only when a fixed
 * greeting of the same day is drawn above that message.
 */

const TASK_ID = "task-greeting-day";
const CHAT_ID = "bot-greeting-day";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

/** Earlier today, so both the greeting and the first message read "Today". */
const TODAY = new Date().setHours(0, 1, 0, 0);

function recordFixed(mode: "fixed" | "none"): void {
  recordChatGreeting({
    chatId: CHAT_ID,
    taskId: TASK_ID,
    script: "bot",
    mode,
    at: TODAY,
    opensInTabId: null,
  });
}

function Probe(): ReactNode {
  const marks = useCourierThreadMarks();
  return (
    <output data-testid="day-labels">
      {JSON.stringify([...(marks?.dayBefore.values() ?? [])])}
    </output>
  );
}

/** The day labels drawn above the rows of a chat whose one message was sent today. */
function dayLabels(): ReadonlyArray<string> {
  const message = { ...makeMessageAt(0, "user", TODAY + 60_000) };
  const { getByTestId } = render(
    <ChatGreetingHeader taskId={TASK_ID} chatId={CHAT_ID} opening="other">
      <CourierThreadProvider
        isOldMessage={null}
        previousAt={null}
        rows={transcriptListRows({
          window: null,
          rendered: [message],
          splitLongTurns: true,
          oldHistory: null,
        })}
        sourceRows={[message]}
        epicId={TASK_ID}
        hostId={null}
        chatId={CHAT_ID}
      >
        <Probe />
      </CourierThreadProvider>
    </ChatGreetingHeader>,
  );
  const labels: unknown = JSON.parse(getByTestId("day-labels").textContent);
  if (!Array.isArray(labels)) throw new Error("expected a list of labels");
  return labels.map(String);
}

beforeEach(() => {
  forgetChatGreeting(CHAT_ID);
});

afterEach(() => {
  cleanup();
  forgetChatGreeting(CHAT_ID);
});

describe("the day line above a bot's first message", () => {
  it("is drawn for a bot recorded as greeting with nothing", () => {
    recordFixed("none");

    expect(dayLabels()).toEqual(["Today"]);
  });

  it("is drawn for a bot with no record", () => {
    expect(dayLabels()).toEqual(["Today"]);
  });

  it("is left to the fixed greeting drawn above it when that was sent the same day", () => {
    recordFixed("fixed");

    expect(dayLabels()).toEqual([]);
  });
});
