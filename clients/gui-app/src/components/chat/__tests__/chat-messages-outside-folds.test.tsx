import {
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { indexedIssue } from "./chat-activity-navigation-fixtures";
import { formatMessageTime } from "@/lib/relative-time";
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
  it.each([
    { name: "same day", minutes: 1 },
    { name: "previous day", minutes: 14 * 60 },
    { name: "no service time", minutes: null },
  ])(
    "uses Detailed’s timestamp and adds the date only when the arrival day differs ($name)",
    async ({ minutes }) => {
      const arrived = new Date(2026, 11, 12, 13).getTime();
      const occurredAt =
        minutes === null ? undefined : arrived - minutes * 60_000;
      const row = outsideMessage(0, QUESTION, arrived);
      if (!row.externalMessage) throw new Error("Expected an outside message");
      const message = {
        ...row,
        externalMessage: { ...row.externalMessage, occurredAt },
      };
      const mounted = mount({ ...scene(null, [message]), courierSkin: false });
      await settle();
      const expected = occurredAt ?? arrived;
      const iso = new Date(expected).toISOString();
      expect(
        screen.getByTestId("chat-message-timestamp").getAttribute("datetime"),
      ).toBe(iso);

      mounted.update({ courierSkin: true });
      await settle();
      await press(divider());
      const preview = screen.getByTestId("outside-activity-cards");
      const time = within(preview).getByRole("time");
      expect(time.getAttribute("datetime")).toBe(iso);
      expect(time.textContent).toBe(formatMessageTime(expected, arrived));
    },
  );

  it("waits for the service time when an open preview loads its message", async () => {
    const arrived = new Date(2026, 11, 12, 13).getTime();
    const row = outsideMessage(0, QUESTION, arrived);
    if (!row.externalMessage) throw new Error("Expected an outside message");
    const occurredAt = arrived - 60_000;
    const message = {
      ...row,
      externalMessage: { ...row.externalMessage, occurredAt },
    };
    const skeleton = [{ ...indexedIssue(message), createdAt: arrived }];
    const transcriptWindow = (loaded: boolean) =>
      windowOf({
        rowCount: 1,
        skeleton,
        skeletonComplete: true,
        invalidated: false,
        spans: loaded ? [span(0, [message.id])] : [],
      });
    const view = mount({
      ...scene(null, []),
      transcriptWindow: transcriptWindow(false),
    });
    await settle();
    await press(divider());
    const preview = screen.getByTestId("outside-activity-cards");
    expect(within(preview).queryByRole("time")).toBeNull();

    view.update({
      messages: [message],
      transcriptWindow: transcriptWindow(true),
    });
    await settle();
    expect(within(preview).getByRole("time").getAttribute("datetime")).toBe(
      new Date(occurredAt).toISOString(),
    );
  });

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

it("keeps focus on an open line when a local send sorts between a question and its late event", async () => {
  const question: ChatMessage = {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:R1",
    joiningOutside: true,
    segments: [
      {
        id: "question",
        kind: "interview",
        status: "streaming",
        toolName: "AskUserQuestion",
        questions: [
          {
            questionId: null,
            question: "Which database?",
            header: null,
            options: [],
            multiSelect: false,
            allowsCustomAnswer: null,
          },
        ],
        answers: [],
        draftAnswers: [],
        outcome: null,
        settlement: null,
        error: null,
        delivery: null,
        forkedWithoutAnswer: false,
      },
    ],
  };
  const before = [outsideMessage(0, QUESTION, 100), question];
  const late = outsideMessage(2, "Update", 130);
  const local = { ...userRow(3, "New", 130 - 300), statusLabel: "Sending" };
  const mounted = mount(scene(null, [...before, late]));
  await settle();
  const button = within(screen.getAllByTestId("outside-fold")[1]).getByRole(
    "button",
  );
  button.focus();
  await press(button);
  expect(document.activeElement).toBe(button);
  for (const suffix of [
    [local, late],
    [late, local],
  ]) {
    mounted.update({ messages: [...before, ...suffix] });
    await settle();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("outside-activity-cards")).toBeTruthy();
  }
});

it("keeps separate lines on either side of a waiting local send", async () => {
  const first = outsideMessage(0, QUESTION, 100);
  const late = outsideMessage(2, "Update", 130);
  const waiting = { ...userRow(1, "New", 110), statusLabel: "Waiting" };
  const mounted = mount(scene(null, [first, waiting, late]));
  await settle();
  const [before, after] = screen.getAllByTestId("outside-fold");
  await press(within(after).getByRole("button"));
  expect(within(before).getByRole("button").getAttribute("aria-expanded")).toBe(
    "false",
  );
  mounted.update({
    messages: [first, { ...waiting, id: "another-local" }, late],
  });
  await settle();
  expect(screen.getAllByTestId("outside-fold")[1]).toBe(after);
});

it("keeps Linear assignments separate from comments in both views", async () => {
  const assignment = "Assigned by Priya Shah. Check the release build.";
  const message = outsideMessage(0, assignment, 100);
  const external = message.externalMessage;
  if (!external?.place) throw new Error("Expected a place");
  const row = {
    ...message,
    externalMessage: {
      ...external,
      sender: { ...external.sender, provider: "linear" },
      place: {
        ...external.place,
        id: "team:release",
        name: "Release",
        kind: "team" as const,
        thread: "issue/session",
        threadKey: "REL-42",
      },
    },
  };
  const mounted = mount(scene(null, [row]));
  await settle();
  expect(divider().getAttribute("aria-label")).toBe("REL-42 · 1 event");
  await press(divider());
  expect(screen.getByText(assignment)).toBeTruthy();
  mounted.update({ courierSkin: false });
  await settle();
  expect(screen.queryByTestId("outside-fold")).toBeNull();
  expect(screen.getByText(assignment)).toBeTruthy();
});
