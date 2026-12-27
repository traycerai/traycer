import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  sceneIdentity,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  useThreadReadStore.setState({ byChatId: {} });
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

const QUESTION = "Is the mango build green?";
const ANSWER = "The papaya run passed.";
const THREAD = "build-thread";

function outsideMessage(
  index: number,
  content: string,
  at: number,
): ChatMessage {
  return {
    ...userRow(index, content, at),
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: THREAD,
        threadTitle: "Build status",
        message: `vendor-${String(index)}`,
        asked: true,
        url: `https://slack.example/messages/${String(index)}`,
        botsInARow: null,
      },
      ended: true,
    },
  };
}

function answer(): ChatMessage {
  return {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [
      {
        id: "answer-words",
        kind: "text",
        markdown: ANSWER,
        isStreaming: false,
        answersEvent: { messageId: "message-0" },
        connectorPost: {
          sendId: "send-answer",
          provider: "slack",
          place: { id: "C-eng", name: "#eng", kind: "public" },
          thread: THREAD,
          status: "posted",
          cause: null,
          reason: null,
          dismissed: false,
          text: ANSWER,
          files: [],
          url: null,
        },
      },
    ],
  };
}

function divider(): HTMLElement {
  return within(screen.getByTestId("outside-fold")).getByRole("button");
}

async function press(element: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
}

describe("outside activity in the list", () => {
  it("shows an activity line and expands its conversation into transcript rows", async () => {
    mount(scene(null, [outsideMessage(0, QUESTION, 100), answer()]));
    await settle();

    expect(divider().textContent).toContain("#eng");
    expect(divider().textContent).toContain("1 message");
    expect(screen.queryByText(ANSWER)).toBeNull();

    await press(divider());
    const preview = screen.getByRole("button", { name: /Priya Shah/ });
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(screen.queryByText(ANSWER)).toBeNull();

    await press(preview);
    expect(screen.getAllByText(ANSWER).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Open in Slack/ })).toBeTruthy();
    expect(rowOf("assistant:turn-1")).not.toBeNull();
    expect(screen.getByTestId("outside-activity-cards")).toBeTruthy();
    expect(screen.queryByTestId("outside-fold-box")).toBeNull();
  });

  it("retains an opened thread as another message arrives", async () => {
    const initial = [outsideMessage(0, QUESTION, 100), answer()];
    const mounted = mount(scene(null, initial));
    await settle();
    await press(divider());
    await press(screen.getByRole("button", { name: /Priya Shah/ }));
    expect(screen.getAllByText(ANSWER).length).toBeGreaterThan(0);

    mounted.update({
      messages: [
        ...initial,
        outsideMessage(2, "The rebuild finished too.", 120),
      ],
    });
    await settle();

    expect(divider().getAttribute("aria-expanded")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: /Priya Shah/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen.getAllByText("The rebuild finished too.").length,
    ).toBeGreaterThan(0);
  });

  it("shows a failed answer in a read-only place card without post actions", async () => {
    const failedPost: ChatMessage = {
      ...makeMessageAt(1, "assistant", 110),
      id: "assistant:failed-post",
      completedAt: 111,
      segments: [
        {
          ...sendTool("failed-post", "The papaya run passed."),
          toolName: "traycer_post",
          agentMessageSend: null,
          answersEvent: { messageId: "message-0" },
          connectorPost: {
            sendId: "send-1",
            provider: "slack",
            place: {
              id: "C-eng",
              name: "#eng",
              kind: "public",
            },
            thread: null,
            status: "failed",
            cause: "no_answer",
            reason: null,
            dismissed: false,
            text: "The papaya run passed.",
            files: [],
            url: null,
          },
        },
      ],
    };
    mount(scene(null, [outsideMessage(0, QUESTION, 100), failedPost]));
    await settle();

    expect(divider().textContent).toContain("not sent");
    await press(divider());
    expect(screen.getByRole("alert").textContent).toContain(
      "The answer to Priya Shah was not sent",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});
