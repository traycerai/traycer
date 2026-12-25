import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  mountWithFind,
  rowOf,
  scene,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const QUESTION = "Is the mango build green?";
const ANSWER = "The papaya run passed.";

const ROWS: readonly ChatMessage[] = [
  {
    ...userRow(0, QUESTION, 100),
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "vendor-1",
        asked: true,
        url: null,
        botsInARow: null,
      },
      ended: true,
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [sendTool("send-1", ANSWER)],
  },
];

const LAST_WORDS = "The kiwi box is out of memory.";

/** The bot finished with a message and wrote nothing back to the service. */
const UNANSWERED: readonly ChatMessage[] = [
  {
    ...userRow(0, QUESTION, 100),
    externalMessage: {
      sender: { displayName: "Dana Reed", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "vendor-2",
        asked: true,
        url: null,
        botsInARow: null,
      },
      ended: true,
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [
      {
        id: "last-words",
        kind: "text",
        markdown: LAST_WORDS,
        isStreaming: false,
        answersEvent: { messageId: "message-0" },
      },
    ],
  },
];

function dividerToggle(): HTMLElement {
  return within(screen.getByTestId("outside-fold")).getByRole("button");
}

function drawn(): { readonly question: boolean; readonly answer: boolean } {
  return {
    question: screen.queryByText(QUESTION) !== null,
    answer: screen.queryByText(ANSWER) !== null,
  };
}

async function press(element: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
}

describe("finished outside exchanges in the list", () => {
  it("draws a bot's conversation folded, and the divider opens and closes it", async () => {
    mount(scene(null, ROWS));
    await settle();
    expect(dividerToggle().textContent).toBe("Priya Shah · #eng");
    expect(drawn()).toEqual({ question: false, answer: false });

    await press(dividerToggle());
    expect(drawn()).toEqual({ question: true, answer: true });

    await press(dividerToggle());
    expect(drawn()).toEqual({ question: false, answer: false });
  });

  it("folds the words nobody outside got with their message, under no Sent to", async () => {
    mount(scene(null, UNANSWERED));
    await settle();
    expect(dividerToggle().textContent).toBe("Dana Reed · #eng");
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByText(LAST_WORDS)).toBeNull();

    await press(dividerToggle());

    expect(
      screen
        .getByText(QUESTION)
        .compareDocumentPosition(screen.getByText(LAST_WORDS)),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText(/Sent to/)).toBeNull();
  });

  it("draws the whole exchange and no divider in the Detailed view", async () => {
    mount({ ...scene(null, ROWS), courierSkin: false });
    await settle();

    expect(screen.queryByTestId("outside-fold")).toBeNull();
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(rowOf("assistant:turn-1")).not.toBeNull();
  });

  it("opens the fold over a word find matches inside it", async () => {
    const { adapter } = mountWithFind(scene(null, ROWS));
    await settle();

    act(() => {
      void adapter().search({
        requestId: 1,
        query: "papaya",
        matchCase: false,
      });
    });
    await settle();

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(dividerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(drawn()).toEqual({ question: true, answer: true });
  });

  it("counts the writer and place once, not again for the divider", async () => {
    const { adapter } = mountWithFind(scene(null, ROWS));
    await settle();

    act(() => {
      void adapter().search({ requestId: 1, query: "#eng", matchCase: false });
    });
    await settle();

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
  });
});
